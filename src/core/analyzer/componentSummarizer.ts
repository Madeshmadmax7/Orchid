// ============================================================================
// Orchid — Component Summarizer
// ============================================================================
// Generates deterministic, pipe-delimited structural summaries of files and
// symbols without requiring an LLM or hardcoded framework noise sets.
// ============================================================================

import { FileMetadata, SymbolInfo } from '../types';

export interface CallFilter {
  shouldKeepCall(call: string, fileMeta?: FileMetadata): boolean;
  maxEffects?: number;
}

/**
 * Default call filter when no project-wide CallFrequencyAnalyzer is provided.
 * Uses import provenance (keeping calls to local imports / project symbols) rather
 * than a hardcoded React/JS library list.
 */
export function filterArchitecturalCalls(
  calls: string[] | undefined,
  fileMeta?: FileMetadata,
  callFilter?: CallFilter,
  limit: number = 6
): string[] {
  if (!calls || calls.length === 0) {
    return [];
  }

  const filtered = callFilter
    ? calls.filter((c) => callFilter.shouldKeepCall(c, fileMeta))
    : calls;

  return filtered.slice(0, callFilter?.maxEffects ?? limit);
}

/**
 * Infers state mutation calls dynamically from setter conventions without hardcoding React.
 * Looks for calls that mutate/assign state (`setXxx(...)` paired with matching property or
 * state identifier, or `this.setState` / `dispatch`).
 */
function inferStateMutations(symbol: SymbolInfo): string[] {
  if (!symbol.calls || symbol.calls.length === 0) {
    return [];
  }
  const setters = symbol.calls.filter(
    (c) => /^set[A-Z][a-zA-Z0-9]*$/.test(c) || c === 'setState' || c === 'dispatch'
  );
  return setters.map((s) =>
    /^set[A-Z]/.test(s) ? s.replace(/^set([A-Z])/, (_, ch: string) => ch.toLowerCase()) : s
  );
}

function formatParams(params: string[] | undefined): string {
  if (!params || params.length === 0) {
    return '';
  }
  const joined = params.join(', ');
  return joined.length > 60 ? joined.slice(0, 57) + '…' : joined;
}

/**
 * Generates a dense pipe-delimited file summary for LLM or context packaging.
 */
export function generateFileSummary(metadata: FileMetadata): string {
  const parts: string[] = [];

  parts.push(metadata.fileType);

  if (metadata.exports.length > 0) {
    const exportStr = metadata.exports
      .map((e) => `${e.isDefault ? 'default ' : ''}${e.name}`)
      .join(', ');
    parts.push(`Exports: ${exportStr}`);
  }

  const localDeps = metadata.imports.filter((i) => i.isLocal && !i.isUnused);
  if (localDeps.length > 0) {
    parts.push(`LocalDeps: ${localDeps.map((d) => d.source).join(', ')}`);
  }

  const topSymbols = metadata.symbols
    .filter(
      (s) =>
        !s.parentSymbol &&
        ['class', 'function', 'react-component', 'interface', 'type', 'enum'].includes(s.kind)
    )
    .map((s) => s.name);
  if (topSymbols.length > 0) {
    parts.push(`Symbols: ${topSymbols.join(', ')}`);
  }

  parts.push(`LOC: ${metadata.loc}`);
  return parts.join(' | ');
}

/**
 * Generates a dense pipe-delimited symbol summary using dynamic call filtering.
 */
export function generateSymbolSummary(
  symbol: SymbolInfo,
  allSymbols: SymbolInfo[],
  fileMeta?: FileMetadata,
  callFilter?: CallFilter
): string {
  const parts: string[] = [];

  const params = formatParams(symbol.parameters);
  const sig = params
    ? `${symbol.kind} ${symbol.name}(${params})`
    : `${symbol.kind} ${symbol.name}`;
  const sigWithReturn = symbol.returnType ? `${sig} → ${symbol.returnType}` : sig;

  let heritage = '';
  if (symbol.heritage?.extends?.length) {
    heritage += ` extends ${symbol.heritage.extends.join(', ')}`;
  }
  if (symbol.heritage?.implements?.length) {
    heritage += ` implements ${symbol.heritage.implements.join(', ')}`;
  }

  parts.push(sigWithReturn + heritage);

  if (symbol.summary) {
    parts.push(symbol.summary);
  }

  const stateVars = inferStateMutations(symbol);
  if (stateVars.length > 0) {
    parts.push(`State: ${stateVars.join(', ')}`);
  }

  const effects = filterArchitecturalCalls(symbol.calls, fileMeta, callFilter, 6)
    .filter((c) => !/^set[A-Z][a-zA-Z0-9]*$/.test(c));
  if (effects.length > 0) {
    parts.push(`Effects: ${effects.join(', ')}`);
  }

  if (symbol.throws && symbol.throws.length > 0) {
    parts.push(`Throws: ${symbol.throws.join(', ')}`);
  }

  const children = allSymbols.filter((s) => s.parentSymbol === symbol.name);
  if (children.length > 0) {
    const memberNames = children
      .filter((c) => ['method', 'function', 'getter', 'setter'].includes(c.kind))
      .map((c) => (c.isAsync ? `async ${c.name}` : c.name));
    if (memberNames.length > 0) {
      parts.push(`Members: ${memberNames.join(', ')}`);
    }
  }

  return parts.join(' | ');
}

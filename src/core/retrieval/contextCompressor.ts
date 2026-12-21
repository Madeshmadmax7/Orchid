// ============================================================================
// Orchid — Context Compressor
// ============================================================================
// Formats retrieved contexts into a token-budgeted representation using
// dynamic project-derived call specificity (no hardcoded noise sets).
// ============================================================================

import {
  RetrievedContext,
  SymbolInfo,
  FileMetadata,
  QueryIntent,
  CompressionResult,
} from '../types';
import { CallFilter, filterArchitecturalCalls } from '../analyzer/componentSummarizer';

const GRAPH_INTENTS = new Set<QueryIntent>([
  'TRACE',
  'MODIFICATION',
  'EXPLAIN',
  'DEPENDENCIES',
  'DEPENDENTS',
  'PROJECT_WIDE',
]);

export class ContextCompressor {
  constructor(
    private callFilter?: CallFilter,
    private maxEffectsPerSymbol: number = 8
  ) {}

  setCallFilter(callFilter: CallFilter): void {
    this.callFilter = callFilter;
  }

  compress(
    contexts: RetrievedContext[],
    maxTokens: number = 5000,
    intent?: QueryIntent
  ): CompressionResult {
    let filesConsidered = 0;
    let symbolsRetrieved = 0;
    for (const ctx of contexts) {
      if (ctx.type === 'file') filesConsidered++;
      else symbolsRetrieved++;
    }

    if (contexts.length === 0) {
      return {
        text: 'No relevant project context found.',
        tokenCount: 0,
        candidateTokenCount: 0,
        filesConsidered,
        symbolsRetrieved,
        symbolsIncluded: 0,
        contextLevels: { L1: 0, L2: 0, L3: 0 },
      };
    }

    const lines: string[] = [];
    lines.push('--- RELEVANT PROJECT CONTEXT ---');

    const baseFooter = '\n--- END PROJECT CONTEXT ---';
    const sectionsOverhead = '\n[Component Architecture]\n[Specific Symbols]';
    let currentTokens = this.estimateTokens(lines[0] + baseFooter + sectionsOverhead);
    let candidateTokens = currentTokens;

    const selectedFiles: string[] = [];
    const selectedSymbols: string[] = [];
    const includedContexts: RetrievedContext[] = [];

    let symbolsIncluded = 0;
    const contextLevels = { L1: 0, L2: 0, L3: 0 };

    for (const ctx of contexts) {
      const chunk = this.formatContext(ctx);
      candidateTokens += this.estimateTokens(chunk);
    }

    for (const ctx of contexts) {
      const chunk = this.formatContext(ctx);
      const chunkTokens = this.estimateTokens(chunk);

      if (currentTokens + chunkTokens > maxTokens) {
        break;
      }

      currentTokens += chunkTokens;
      includedContexts.push(ctx);

      if (ctx.type === 'file') {
        selectedFiles.push(chunk);
      } else {
        selectedSymbols.push(chunk);
        symbolsIncluded++;
      }

      if (ctx.type === 'file') {
        if (ctx.relevanceScore < 0.4) contextLevels.L1++;
        else if (ctx.relevanceScore < 0.8) contextLevels.L2++;
        else contextLevels.L3++;
      } else {
        if (ctx.relevanceScore < 0.5) contextLevels.L1++;
        else if (ctx.relevanceScore < 0.8) contextLevels.L2++;
        else contextLevels.L3++;
      }
    }

    if (selectedFiles.length === 0 && selectedSymbols.length === 0) {
      const fallbackText = 'No relevant project context found.';
      return {
        text: fallbackText,
        tokenCount: this.estimateTokens(fallbackText),
        candidateTokenCount: candidateTokens,
        filesConsidered,
        symbolsRetrieved,
        symbolsIncluded,
        contextLevels,
      };
    }

    if (intent && GRAPH_INTENTS.has(intent)) {
      const graphSection = this.formatGraphEdges(includedContexts);
      if (graphSection) {
        const graphTokens = this.estimateTokens(graphSection);
        if (currentTokens + graphTokens <= maxTokens * 1.05) {
          lines.push('\n[Call Graph]');
          lines.push(graphSection);
        }
      }
    }

    if (selectedFiles.length > 0) {
      lines.push('\n[Component Architecture]');
      lines.push(...selectedFiles);
    }

    if (selectedSymbols.length > 0) {
      lines.push('\n[Specific Symbols]');
      lines.push(...selectedSymbols);
    }

    lines.push('\n--- END PROJECT CONTEXT ---');
    const text = lines.join('\n');

    return {
      text,
      tokenCount: this.estimateTokens(text),
      candidateTokenCount: candidateTokens,
      filesConsidered,
      symbolsRetrieved,
      symbolsIncluded,
      contextLevels,
    };
  }

  private estimateTokens(text: string): number {
    return Math.ceil(text.length / 4);
  }

  private formatContext(ctx: RetrievedContext): string {
    if (ctx.type === 'file') {
      const header = `\n## ${ctx.filePath}\n`;
      const body = ctx.fileMeta
        ? this.formatFile(this.stripFileMeta(ctx.fileMeta), ctx.relevanceScore)
        : ctx.content;
      return header + body;
    }

    const header = ctx.filePath ? `\n## ${ctx.filePath} (Symbol)\n` : '';
    const body = ctx.symbolInfo
      ? this.formatSymbol(
          this.stripSymbolMeta(ctx.symbolInfo),
          ctx.relevanceScore,
          ctx.fileMeta
        )
      : ctx.content;
    return header + body;
  }

  private stripFileMeta(file: FileMetadata): FileMetadata {
    return {
      ...file,
      hash: '',
      lastAnalyzed: 0,
      // Keep unused local imports visible (tagged in formatFile) so refactors don't break imports
      imports: file.imports.filter((i) => !i.isUnused || i.isLocal),
      symbols: file.symbols.map((s) => this.stripSymbolMeta(s)),
    };
  }

  private stripSymbolMeta(sym: SymbolInfo): SymbolInfo {
    const { hash: _hash, id: _id, ...rest } = sym;
    return { ...rest, id: '' };
  }

  private formatGraphEdges(contexts: RetrievedContext[]): string {
    const edges: string[] = [];
    const seen = new Set<string>();

    const pushEdgesFor = (sym: SymbolInfo, fileMeta?: FileMetadata): void => {
      if (!sym.calls || sym.calls.length === 0 || seen.has(sym.name)) {
        return;
      }
      seen.add(sym.name);
      const meaningful = filterArchitecturalCalls(
        sym.calls,
        fileMeta,
        this.callFilter,
        this.maxEffectsPerSymbol
      );
      if (meaningful.length === 0) return;
      edges.push(`${sym.name} → ${meaningful.join(', ')}`);
    };

    for (const ctx of contexts) {
      if (ctx.symbolInfo) {
        pushEdgesFor(ctx.symbolInfo, ctx.fileMeta);
      }
    }

    for (const ctx of contexts) {
      if (ctx.type === 'file' && ctx.fileMeta) {
        for (const sym of ctx.fileMeta.symbols) {
          pushEdgesFor(sym, ctx.fileMeta);
        }
      }
    }

    return edges.join('\n');
  }

  private formatFile(file: FileMetadata, score: number): string {
    const exports = file.exports
      .map((e) => `${e.isDefault ? 'default ' : ''}${e.name}`)
      .join(', ');

    if (score < 0.4) {
      return `${file.summary || file.fileType} | Exports: ${exports}`;
    }

    const localDeps = file.imports
      .filter((i) => i.isLocal && !i.isUnused)
      .map((i) => i.source)
      .join(', ');
    const unusedLocalDeps = file.imports
      .filter((i) => i.isLocal && i.isUnused)
      .map((i) => i.source)
      .join(', ');

    if (score < 0.8) {
      let out = `${file.summary || file.fileType} | Exports: ${exports}`;
      if (localDeps) out += ` | LocalDeps: ${localDeps}`;
      if (unusedLocalDeps) out += ` | UnusedDeps: ${unusedLocalDeps}`;
      return out;
    }

    const externalDeps = file.imports
      .filter((i) => !i.isLocal && !i.isUnused)
      .map((i) => i.source)
      .join(', ');
    const topSymbols = file.symbols
      .filter(
        (s) =>
          !s.parentSymbol &&
          ['class', 'function', 'react-component', 'interface'].includes(s.kind)
      )
      .map((s) => s.name)
      .join(', ');

    let out = `${file.summary || file.fileType} | Exports: ${exports}`;
    if (localDeps) out += ` | LocalDeps: ${localDeps}`;
    if (unusedLocalDeps) out += ` | UnusedDeps: ${unusedLocalDeps}`;
    if (externalDeps) out += ` | Ext: ${externalDeps}`;
    if (topSymbols) out += ` | Symbols: ${topSymbols}`;
    return out;
  }

  private formatSymbol(
    symbol: SymbolInfo,
    score: number,
    fileMeta?: FileMetadata
  ): string {
    const params = symbol.parameters?.join(', ') || '';
    const sig = params
      ? `${symbol.kind} ${symbol.name}(${params})`
      : `${symbol.kind} ${symbol.name}`;
    const sigWithReturn = symbol.returnType ? `${sig} → ${symbol.returnType}` : sig;

    if (score < 0.5) {
      return `- ${sigWithReturn}: ${symbol.summary || 'No summary'}`;
    }

    let out = `- ${sigWithReturn} (L${symbol.startLine}-${symbol.endLine}): ${
      symbol.summary || 'No summary'
    }`;

    const meaningfulCalls = filterArchitecturalCalls(
      symbol.calls,
      fileMeta,
      this.callFilter,
      score < 0.8 ? 6 : this.maxEffectsPerSymbol
    );
    if (meaningfulCalls.length > 0) {
      out += `\n  Effects: ${meaningfulCalls.join(', ')}`;
    }

    if (score >= 0.8) {
      if (symbol.throws && symbol.throws.length > 0) {
        out += `\n  Throws: ${symbol.throws.join(', ')}`;
      }
      if (fileMeta) {
        const children = fileMeta.symbols.filter(
          (s) => s.parentSymbol === symbol.name
        );
        if (children.length > 0) {
          const memberStr = children
            .map((c) => `${c.isAsync ? 'async ' : ''}${c.kind} ${c.name}`)
            .join(', ');
          out += `\n  Members: ${memberStr}`;
        }
      }
    }

    return out;
  }
}

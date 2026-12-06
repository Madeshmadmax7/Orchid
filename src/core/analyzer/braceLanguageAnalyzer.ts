// ============================================================================
// Orchid — Brace-Scoped Language Analyzer (Go, Rust, Java)
// ============================================================================
// Deterministic comment/string-sanitized structural parser for Go, Rust, and Java.
// Extracts symbols, signatures, doc comments, visibility exports, imports,
// outgoing calls, and error/throw signals without requiring external binaries.
// ============================================================================

import { SymbolInfo, ImportInfo, ExportInfo, Language } from '../types';
import { computeHash, normalizePath } from '../utils/fileUtils';

const COMMON_KEYWORDS = new Set([
  'if', 'else', 'for', 'while', 'switch', 'case', 'match', 'return',
  'func', 'fn', 'def', 'class', 'struct', 'interface', 'trait', 'enum',
  'impl', 'pub', 'public', 'private', 'protected', 'static', 'final',
  'new', 'throw', 'throws', 'catch', 'try', 'import', 'package', 'use',
  'mod', 'let', 'const', 'var', 'type', 'defer', 'go', 'select', 'async',
  'await', 'sizeof', 'typeof', 'super', 'this', 'self',
]);

interface SanitizedBraceResult {
  codeLines: string[];
  leadingDocs: Map<number, string>;
}

/**
 * Strips // and /* * / comments plus string literals while capturing leading doc comments
 * immediately preceding declarations.
 */
function sanitizeBraceSource(rawLines: string[]): SanitizedBraceResult {
  const codeLines: string[] = [];
  const leadingDocs = new Map<number, string>();

  let inBlockComment = false;
  let blockDocBuffer: string[] = [];
  let pendingDoc = '';
  let docLineBuffer: string[] = [];

  const flushDoc = (lineIdx: number): void => {
    if (docLineBuffer.length > 0) {
      const joined = docLineBuffer.join(' ').replace(/\s+/g, ' ').trim();
      const firstSentence = joined.match(/^.*?[.?!](?:\s|$)/);
      pendingDoc = firstSentence ? firstSentence[0].trim() : joined;
      docLineBuffer = [];
    }
    if (pendingDoc) {
      leadingDocs.set(lineIdx, pendingDoc);
      pendingDoc = '';
    }
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    let out = '';
    let idx = 0;
    let onlyComment = true;

    while (idx < line.length) {
      if (inBlockComment) {
        const endIdx = line.indexOf('*/', idx);
        if (endIdx === -1) {
          blockDocBuffer.push(line.slice(idx).replace(/^\s*\*\s?/, '').trim());
          idx = line.length;
        } else {
          blockDocBuffer.push(line.slice(idx, endIdx).replace(/^\s*\*\s?/, '').trim());
          const joined = blockDocBuffer.join(' ').replace(/\s+/g, ' ').trim();
          const firstSentence = joined.match(/^.*?[.?!](?:\s|$)/);
          pendingDoc = firstSentence ? firstSentence[0].trim() : joined;
          blockDocBuffer = [];
          inBlockComment = false;
          idx = endIdx + 2;
        }
        continue;
      }

      const ch = line[idx];
      if (ch === '/' && line[idx + 1] === '/') {
        const commentText = line.slice(idx + 2).replace(/^\/+\s?/, '').trim();
        if (onlyComment && commentText) {
          docLineBuffer.push(commentText);
        }
        break;
      }

      if (ch === '/' && line[idx + 1] === '*') {
        inBlockComment = true;
        blockDocBuffer = [];
        idx += 2;
        continue;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        onlyComment = false;
        const quote = ch;
        out += quote;
        idx++;
        while (idx < line.length) {
          if (quote !== '`' && line[idx] === '\\') {
            idx += 2;
            continue;
          }
          if (line[idx] === quote) {
            out += quote;
            idx++;
            break;
          }
          idx++;
        }
        continue;
      }

      if (!/\s/.test(ch)) {
        onlyComment = false;
      }
      out += ch;
      idx++;
    }

    const trimmed = out.trim();
    if (trimmed.length > 0) {
      flushDoc(i);
    } else if (!onlyComment && !inBlockComment) {
      docLineBuffer = [];
      pendingDoc = '';
    }

    codeLines.push(out);
  }

  return { codeLines, leadingDocs };
}

function countBraceDelta(line: string): number {
  let delta = 0;
  for (const ch of line) {
    if (ch === '{') delta++;
    else if (ch === '}') delta--;
  }
  return delta;
}

function extractLineCallsAndThrows(
  codeLine: string,
  calls: Set<string>,
  throws: Set<string>
): void {
  const callRegex = /\b([A-Za-z_][A-Za-z0-9_]*(?:(?:\.|::)[A-Za-z_][A-Za-z0-9_]*)*)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = callRegex.exec(codeLine)) !== null) {
    const callee = match[1].replace(/::/g, '.');
    const before = codeLine.slice(0, match.index).trimEnd();
    if (/\b(func|fn|class|interface|struct|trait|enum)\s*$/.test(before)) {
      continue;
    }
    const root = callee.split('.')[0];
    if (COMMON_KEYWORDS.has(root)) continue;
    calls.add(callee);
  }

  const throwMatch = codeLine.match(/\bthrow\s+new\s+([A-Za-z_][A-Za-z0-9_.]*)/);
  if (throwMatch) throws.add(throwMatch[1]);

  if (/\bpanic!\s*\(/.test(codeLine)) {
    throws.add('panic!');
  }
}

interface BraceScope {
  symbol?: SymbolInfo;
  closeDepth: number;
  startIndex: number;
  calls: Set<string>;
  throws: Set<string>;
  isClassLike?: boolean;
}

export function extractBraceLanguageSymbols(
  content: string,
  filePath: string,
  language: Extract<Language, 'go' | 'rust' | 'java'>
): SymbolInfo[] {
  const symbols: SymbolInfo[] = [];
  const rawLines = content.split(/\r?\n/);
  const normalizedPath = normalizePath(filePath);
  const { codeLines, leadingDocs } = sanitizeBraceSource(rawLines);

  const scopes: BraceScope[] = [];
  let braceDepth = 0;

  const makeId = (name: string, kind: string, parent?: string): string =>
    `${normalizedPath}#${parent ? `${parent}.` : ''}${name}:${kind}`;

  const currentClassLikeName = (): string | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].isClassLike && scopes[i].symbol) {
        return scopes[i].symbol!.name;
      }
    }
    return undefined;
  };

  const currentCallableScope = (): BraceScope | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const k = scopes[i].symbol?.kind;
      if (k === 'function' || k === 'method' || k === 'constructor') {
        return scopes[i];
      }
    }
    return undefined;
  };

  const closeScopesAtDepth = (depthAfterLine: number, lineNum: number): void => {
    while (scopes.length > 0 && depthAfterLine < scopes[scopes.length - 1].closeDepth) {
      const closed = scopes.pop()!;
      if (closed.symbol) {
        closed.symbol.endLine = Math.max(closed.symbol.startLine, lineNum);
        closed.symbol.hash = computeHash(
          rawLines.slice(closed.startIndex, closed.symbol.endLine).join('\n')
        );
        if (closed.calls.size > 0) closed.symbol.calls = Array.from(closed.calls);
        if (closed.throws.size > 0) closed.symbol.throws = Array.from(closed.throws);
      }
    }
  };

  for (let i = 0; i < codeLines.length; i++) {
    const line = codeLines[i];
    const trimmed = line.trim();
    const depthBefore = braceDepth;
    const delta = countBraceDelta(line);
    const depthAfter = Math.max(0, depthBefore + delta);

    if (!trimmed) {
      braceDepth = depthAfter;
      closeScopesAtDepth(braceDepth, i + 1);
      continue;
    }

    const docSummary = leadingDocs.get(i);
    let matchedDecl = false;

    if (language === 'go') {
      // Go type struct / interface
      const typeMatch = trimmed.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/);
      if (typeMatch) {
        const [, name, kindWord] = typeMatch;
        const kind = kindWord === 'interface' ? 'interface' : 'class';
        const sym: SymbolInfo = {
          id: makeId(name, kind),
          name,
          kind,
          startLine: i + 1,
          endLine: i + 1,
          isExported: /^[A-Z]/.test(name),
          summary: docSummary,
        };
        symbols.push(sym);
        if (line.includes('{')) {
          scopes.push({
            symbol: sym,
            closeDepth: depthBefore + 1,
            startIndex: i,
            calls: new Set(),
            throws: new Set(),
            isClassLike: true,
          });
        }
        matchedDecl = true;
      }

      // Go func or method with receiver: func (r *Receiver) Name(params) retType
      if (!matchedDecl) {
        const fnMatch = trimmed.match(
          /^func\s*(?:\(\s*[A-Za-z_][A-Za-z0-9_]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*([^{]*)/
        );
        if (fnMatch) {
          const receiver = fnMatch[1];
          const name = fnMatch[2];
          const params = fnMatch[3] ? fnMatch[3].split(',').map((p) => p.trim()).filter(Boolean) : [];
          const ret = fnMatch[4]?.trim() || undefined;
          const kind = receiver ? 'method' : 'function';
          const sym: SymbolInfo = {
            id: makeId(name, kind, receiver),
            name,
            kind,
            startLine: i + 1,
            endLine: i + 1,
            parameters: params,
            returnType: ret,
            isExported: !receiver && /^[A-Z]/.test(name),
            parentSymbol: receiver,
            summary: docSummary,
          };
          symbols.push(sym);
          if (line.includes('{')) {
            scopes.push({
              symbol: sym,
              closeDepth: depthBefore + 1,
              startIndex: i,
              calls: new Set(),
              throws: new Set(),
            });
          }
          matchedDecl = true;
        }
      }
    } else if (language === 'rust') {
      // Rust struct / enum / trait
      const containerMatch = trimmed.match(
        /^(pub(?:\([^)]+\))?\s+)?(struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/
      );
      if (containerMatch) {
        const isPub = Boolean(containerMatch[1]);
        const kindWord = containerMatch[2];
        const name = containerMatch[3];
        const kind =
          kindWord === 'enum' ? 'enum' : kindWord === 'trait' ? 'interface' : 'class';
        const sym: SymbolInfo = {
          id: makeId(name, kind),
          name,
          kind,
          startLine: i + 1,
          endLine: i + 1,
          isExported: isPub,
          summary: docSummary,
        };
        symbols.push(sym);
        if (line.includes('{')) {
          scopes.push({
            symbol: sym,
            closeDepth: depthBefore + 1,
            startIndex: i,
            calls: new Set(),
            throws: new Set(),
            isClassLike: true,
          });
        }
        matchedDecl = true;
      }

      // Rust impl block: impl [Trait for] TypeName
      if (!matchedDecl) {
        const implMatch = trimmed.match(
          /^impl(?:<[^>]+>)?\s+(?:([A-Za-z_][A-Za-z0-9_:]*)\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/
        );
        if (implMatch && line.includes('{')) {
          const targetType = implMatch[2];
          scopes.push({
            symbol: {
              id: makeId(targetType, 'class'),
              name: targetType,
              kind: 'class',
              startLine: i + 1,
              endLine: i + 1,
              isExported: false,
            },
            closeDepth: depthBefore + 1,
            startIndex: i,
            calls: new Set(),
            throws: new Set(),
            isClassLike: true,
          });
          matchedDecl = true;
        }
      }

      // Rust fn
      if (!matchedDecl) {
        const fnMatch = trimmed.match(
          /^(pub(?:\([^)]+\))?\s+)?(async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]+>)?\s*\(([^)]*)\)\s*(?:->\s*([^{;]+))?/
        );
        if (fnMatch) {
          const isPub = Boolean(fnMatch[1]);
          const isAsync = Boolean(fnMatch[2]);
          const name = fnMatch[3];
          const params = fnMatch[4] ? fnMatch[4].split(',').map((p) => p.trim()).filter(Boolean) : [];
          const ret = fnMatch[5]?.trim();
          const parent = currentClassLikeName();
          const kind = parent ? 'method' : 'function';
          const sym: SymbolInfo = {
            id: makeId(name, kind, parent),
            name,
            kind,
            startLine: i + 1,
            endLine: i + 1,
            parameters: params,
            returnType: ret,
            isExported: isPub,
            isAsync,
            parentSymbol: parent,
            summary: docSummary,
          };
          symbols.push(sym);
          if (line.includes('{')) {
            scopes.push({
              symbol: sym,
              closeDepth: depthBefore + 1,
              startIndex: i,
              calls: new Set(),
              throws: new Set(),
            });
          }
          matchedDecl = true;
        }
      }
    } else if (language === 'java') {
      // Java class / interface / enum / record
      const classMatch = trimmed.match(
        /^(?:(public|protected|private)\s+)?(?:(?:abstract|final|static)\s+)*(class|interface|enum|record)\s+([A-Za-z_][A-Za-z0-9_]*)(?:[^{]*?\bextends\s+([A-Za-z0-9_.,\s<>]+?))?(?:[^{]*?\bimplements\s+([A-Za-z0-9_.,\s<>]+?))?\s*(?:\{|$)/
      );
      if (classMatch) {
        const visibility = classMatch[1];
        const kindWord = classMatch[2];
        const name = classMatch[3];
        const extRaw = classMatch[4]?.split(',').map((s) => s.trim().split('<')[0]).filter(Boolean);
        const implRaw = classMatch[5]?.split(',').map((s) => s.trim().split('<')[0]).filter(Boolean);
        const kind =
          kindWord === 'interface' ? 'interface' : kindWord === 'enum' ? 'enum' : 'class';
        const sym: SymbolInfo = {
          id: makeId(name, kind),
          name,
          kind,
          startLine: i + 1,
          endLine: i + 1,
          isExported: visibility === 'public',
          heritage:
            extRaw?.length || implRaw?.length
              ? { extends: extRaw, implements: implRaw }
              : undefined,
          summary: docSummary,
        };
        symbols.push(sym);
        if (line.includes('{')) {
          scopes.push({
            symbol: sym,
            closeDepth: depthBefore + 1,
            startIndex: i,
            calls: new Set(),
            throws: new Set(),
            isClassLike: true,
          });
        }
        matchedDecl = true;
      }

      // Java method or constructor directly inside a class/interface body (not inside another method)
      if (!matchedDecl && !currentCallableScope()) {
        const parent = currentClassLikeName();
        if (parent && !trimmed.includes('=')) {
          const methodMatch = trimmed.match(
            /^(?:(public|protected|private)\s+)?(?:(static|final|abstract|synchronized|default)\s+)*(?:([A-Za-z_][A-Za-z0-9_<>.[\],\s]*?)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:throws\s+[^{;]+)?\s*(?:\{|;|$)/
          );
          if (
            methodMatch &&
            !COMMON_KEYWORDS.has(methodMatch[4]) &&
            (Boolean(methodMatch[3]?.trim()) || methodMatch[4] === parent)
          ) {
            const visibility = methodMatch[1];
            const isStatic = trimmed.includes(' static ');
            const ret = methodMatch[3]?.trim();
            const name = methodMatch[4];
            const params = methodMatch[5]
              ? methodMatch[5].split(',').map((p) => p.trim()).filter(Boolean)
              : [];
            const kind = name === parent ? 'constructor' : 'method';
            const sym: SymbolInfo = {
              id: makeId(name, kind, parent),
              name,
              kind,
              startLine: i + 1,
              endLine: i + 1,
              parameters: params,
              returnType: ret,
              isExported: visibility === 'public',
              isStatic: isStatic || undefined,
              parentSymbol: parent,
              summary: docSummary,
            };
            symbols.push(sym);
            if (line.includes('{')) {
              scopes.push({
                symbol: sym,
                closeDepth: depthBefore + 1,
                startIndex: i,
                calls: new Set(),
                throws: new Set(),
              });
            }
            matchedDecl = true;
          }
        }
      }
    }

    // Track outgoing calls and throws inside callable scopes
    if (!matchedDecl) {
      const callable = currentCallableScope();
      if (callable) {
        extractLineCallsAndThrows(line, callable.calls, callable.throws);
      }
    }

    braceDepth = depthAfter;
    closeScopesAtDepth(braceDepth, i + 1);
  }

  closeScopesAtDepth(-1, rawLines.length);
  return symbols;
}

export function extractBraceLanguageImports(
  content: string,
  language: Extract<Language, 'go' | 'rust' | 'java'>
): ImportInfo[] {
  const imports: ImportInfo[] = [];
  const { codeLines } = sanitizeBraceSource(content.split(/\r?\n/));

  if (language === 'go') {
    let inImportBlock = false;
    for (const line of codeLines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith('import (')) {
        inImportBlock = true;
        continue;
      }
      if (inImportBlock) {
        if (trimmed === ')') {
          inImportBlock = false;
          continue;
        }
        const m = trimmed.match(/^(?:([A-Za-z_][A-Za-z0-9_]*|\.)\s+)?"([^"]+)"/);
        if (m) {
          const source = m[2];
          const spec = m[1] && m[1] !== '.' ? m[1] : source.split('/').pop() ?? source;
          imports.push({
            source,
            specifiers: [spec],
            isDefault: true,
            isNamespace: true,
            defaultOrNamespaceName: spec,
            isLocal: source.startsWith('.'),
            resolvedPath: source,
          });
        }
        continue;
      }
      const single = trimmed.match(/^import\s+(?:([A-Za-z_][A-Za-z0-9_]*)\s+)?"([^"]+)"/);
      if (single) {
        const source = single[2];
        const spec = single[1] ?? source.split('/').pop() ?? source;
        imports.push({
          source,
          specifiers: [spec],
          isDefault: true,
          isNamespace: true,
          defaultOrNamespaceName: spec,
          isLocal: source.startsWith('.'),
          resolvedPath: source,
        });
      }
    }
  } else if (language === 'rust') {
    for (const line of codeLines) {
      const trimmed = line.trim();
      const useMatch = trimmed.match(/^(?:pub\s+)?use\s+([^;]+);/);
      if (useMatch) {
        const raw = useMatch[1].trim();
        const isLocal = raw.startsWith('crate::') || raw.startsWith('self::') || raw.startsWith('super::');
        const cleaned = raw.replace(/^(crate|self|super)::/, '').split('::{')[0];
        const specMatch = raw.match(/::\{([^}]+)\}/);
        const specifiers = specMatch
          ? specMatch[1].split(',').map((s) => s.trim().split(' as ').pop()!.trim()).filter(Boolean)
          : [raw.split('::').pop()!.split(' as ').pop()!.trim()];
        imports.push({
          source: raw,
          specifiers,
          isDefault: false,
          isNamespace: raw.endsWith('::*'),
          isLocal,
          resolvedPath: cleaned.replace(/::/g, '/'),
        });
      }
    }
  } else if (language === 'java') {
    for (const line of codeLines) {
      const trimmed = line.trim();
      const impMatch = trimmed.match(/^import\s+(?:static\s+)?([A-Za-z0-9_.*]+)\s*;/);
      if (impMatch) {
        const source = impMatch[1];
        const last = source.split('.').pop() ?? source;
        imports.push({
          source,
          specifiers: last === '*' ? [] : [last],
          isDefault: false,
          isNamespace: last === '*',
          isLocal: false,
          resolvedPath: source.replace(/\./g, '/'),
        });
      }
    }
  }

  return imports;
}

export function extractBraceLanguageExports(symbols: SymbolInfo[]): ExportInfo[] {
  return symbols
    .filter((s) => !s.parentSymbol && s.isExported)
    .map((s) => ({
      name: s.name,
      kind: s.kind,
      isDefault: false,
      isReExport: false,
    }));
}

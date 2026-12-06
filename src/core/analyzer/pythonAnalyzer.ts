// ============================================================================
// Orchid — Structural Python Analyzer
// ============================================================================
// Lexical/indentation-aware Python analyzer extracting:
// - Classes, methods, functions (including async & multiline signatures)
// - Class properties / typed attributes & module-level constants
// - Decorators & heritage clauses
// - Triple-quoted docstrings as deterministic summaries
// - Outgoing calls & raised exceptions (raise ...)
// - Relative & package imports + module exports (__all__ or top-level)
// ============================================================================

import * as path from 'path';
import { SymbolInfo, ImportInfo, ExportInfo, SymbolKind } from '../types';
import { computeHash, normalizePath } from '../utils/fileUtils';

const PYTHON_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await',
  'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except',
  'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda',
  'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while',
  'with', 'yield',
]);

interface ScopeFrame {
  symbol: SymbolInfo;
  indent: number;
  startIndex: number;
  awaitingDocstring: boolean;
  calls: Set<string>;
  throws: Set<string>;
}

interface SanitizedLinesResult {
  codeLines: string[];
  docstringStarts: Map<number, { endLine: number; text: string }>;
}

/**
 * Strips comments and string contents from Python source while preserving
 * line numbers and extracting triple-quoted docstring blocks.
 */
function sanitizePythonSource(lines: string[]): SanitizedLinesResult {
  const codeLines: string[] = [];
  const docstringStarts = new Map<number, { endLine: number; text: string }>();

  let inTripleQuote: '"""' | "'''" | null = null;
  let docStartLine = -1;
  let docBuffer: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let out = '';
    let idx = 0;

    while (idx < line.length) {
      if (inTripleQuote) {
        const closeIdx = line.indexOf(inTripleQuote, idx);
        if (closeIdx === -1) {
          docBuffer.push(line.slice(idx));
          idx = line.length;
        } else {
          docBuffer.push(line.slice(idx, closeIdx));
          const fullDoc = docBuffer.join(' ').replace(/\s+/g, ' ').trim();
          const firstSentence = fullDoc.match(/^.*?[.?!](?:\s|$)/);
          docstringStarts.set(docStartLine, {
            endLine: i,
            text: firstSentence ? firstSentence[0].trim() : fullDoc,
          });
          inTripleQuote = null;
          docBuffer = [];
          idx = closeIdx + 3;
          out += '   ';
        }
        continue;
      }

      const ch = line[idx];
      if (ch === '#') {
        break; // Rest of line is comment
      }

      if (line.startsWith('"""', idx) || line.startsWith("'''", idx)) {
        const quote = line.slice(idx, idx + 3) as '"""' | "'''";
        // Check if this triple quote starts as a standalone docstring line
        const prefixTrimmed = line.slice(0, idx).trim();
        const closeIdx = line.indexOf(quote, idx + 3);
        if (closeIdx !== -1) {
          const inner = line.slice(idx + 3, closeIdx).replace(/\s+/g, ' ').trim();
          if (prefixTrimmed === '' && inner) {
            const firstSentence = inner.match(/^.*?[.?!](?:\s|$)/);
            docstringStarts.set(i, {
              endLine: i,
              text: firstSentence ? firstSentence[0].trim() : inner,
            });
          }
          out += '""';
          idx = closeIdx + 3;
        } else {
          inTripleQuote = quote;
          docStartLine = prefixTrimmed === '' ? i : -1;
          docBuffer = [line.slice(idx + 3)];
          idx = line.length;
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        // Consume single-line string literal cleanly so calls/comments inside aren't parsed
        const quote = ch;
        out += quote;
        idx++;
        while (idx < line.length) {
          if (line[idx] === '\\') {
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

      out += ch;
      idx++;
    }

    codeLines.push(out);
  }

  return { codeLines, docstringStarts };
}

function splitParamsTopLevel(paramText: string): string[] {
  const params: string[] = [];
  let current = '';
  let depth = 0;

  for (const ch of paramText) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);

    if (ch === ',' && depth === 0) {
      const trimmed = current.trim();
      if (trimmed) params.push(trimmed);
      current = '';
    } else {
      current += ch;
    }
  }
  const last = current.trim();
  if (last) params.push(last);
  return params;
}

function extractLineCallsAndThrows(
  codeLine: string,
  calls: Set<string>,
  throws: Set<string>
): void {
  // Match function / method calls: foo(...), self.service.run(...), obj.method(...)
  const callRegex = /\b([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*\(/g;
  let match: RegExpExecArray | null;
  while ((match = callRegex.exec(codeLine)) !== null) {
    const callee = match[1];
    // Skip def/class declarations
    const before = codeLine.slice(0, match.index).trimEnd();
    if (/\b(def|class)\s*$/.test(before)) {
      continue;
    }
    const rootIdent = callee.split('.')[0];
    if (PYTHON_KEYWORDS.has(rootIdent)) {
      continue;
    }
    calls.add(callee);
  }

  // Match raise ExceptionType(...) or raise ExceptionType
  const raiseMatch = codeLine.match(/\braise\s+([A-Za-z_][A-Za-z0-9_.]*)/);
  if (raiseMatch) {
    throws.add(raiseMatch[1]);
  }
}

export function extractPythonSymbols(content: string, filePath: string): SymbolInfo[] {
  const symbols: SymbolInfo[] = [];
  const rawLines = content.split(/\r?\n/);
  const normalizedPath = normalizePath(filePath);
  const { codeLines, docstringStarts } = sanitizePythonSource(rawLines);

  const scopeStack: ScopeFrame[] = [];
  let lastNonEmptyLine = 1;

  function generateSymbolId(name: string, kind: string, parentName?: string): string {
    const parentPart = parentName ? `${parentName}.` : '';
    return `${normalizedPath}#${parentPart}${name}:${kind}`;
  }

  function closeScope(frame: ScopeFrame, endLine: number): void {
    frame.symbol.endLine = Math.max(frame.symbol.startLine, endLine);
    const bodyText = rawLines.slice(frame.startIndex, frame.symbol.endLine).join('\n');
    frame.symbol.hash = computeHash(bodyText);
    if (frame.calls.size > 0) {
      frame.symbol.calls = Array.from(frame.calls);
    }
    if (frame.throws.size > 0) {
      frame.symbol.throws = Array.from(frame.throws);
    }
  }

  function currentClassFrame(): ScopeFrame | undefined {
    for (let j = scopeStack.length - 1; j >= 0; j--) {
      if (scopeStack[j].symbol.kind === 'class') {
        return scopeStack[j];
      }
    }
    return undefined;
  }

  function currentCallableFrame(): ScopeFrame | undefined {
    for (let j = scopeStack.length - 1; j >= 0; j--) {
      if (scopeStack[j].symbol.kind === 'function' || scopeStack[j].symbol.kind === 'method') {
        return scopeStack[j];
      }
    }
    return undefined;
  }

  for (let i = 0; i < codeLines.length; i++) {
    const codeLine = codeLines[i];
    const rawLine = rawLines[i];
    const trimmed = codeLine.trim();
    const rawTrimmed = rawLine.trim();

    if (rawTrimmed.length > 0) {
      const indentMatch = rawLine.match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1].length : 0;

      // Skip dedent closing when inside a docstring line that was emptied in codeLines
      if (trimmed.length > 0) {
        while (
          scopeStack.length > 0 &&
          indent <= scopeStack[scopeStack.length - 1].indent
        ) {
          closeScope(scopeStack.pop()!, lastNonEmptyLine);
        }
      }
      lastNonEmptyLine = i + 1;
    }

    // Attach docstring to most recently opened scope if waiting
    const topScope = scopeStack[scopeStack.length - 1];
    if (topScope && topScope.awaitingDocstring) {
      const doc = docstringStarts.get(i);
      if (doc) {
        topScope.symbol.summary = doc.text;
        topScope.awaitingDocstring = false;
        i = doc.endLine;
        lastNonEmptyLine = i + 1;
        continue;
      } else if (trimmed.length > 0) {
        topScope.awaitingDocstring = false;
      }
    }

    if (!trimmed) {
      continue;
    }

    const indent = (rawLine.match(/^(\s*)/)?.[1] ?? '').length;

    // Gather preceding decorators
    const collectDecorators = (declLineIdx: number): { decorators: string[]; firstLine: number } => {
      const decorators: string[] = [];
      let idx = declLineIdx - 1;
      let parenBalance = 0;
      while (idx >= 0) {
        const dLine = codeLines[idx].trim();
        if (!dLine) {
          idx--;
          continue;
        }
        for (const ch of dLine) {
          if (ch === ')') parenBalance++;
          else if (ch === '(') parenBalance--;
        }
        if (dLine.startsWith('@')) {
          const decName = dLine.slice(1).split('(')[0].trim();
          decorators.unshift(decName);
          idx--;
          parenBalance = 0;
        } else if (parenBalance > 0) {
          idx--;
        } else {
          break;
        }
      }
      return {
        decorators,
        firstLine: decorators.length > 0 ? declLineIdx + 1 - decorators.length : declLineIdx + 1,
      };
    };

    // ── Class definition (supports multi-line header) ─────────────────────
    if (/^\s*class\s+[A-Za-z_][A-Za-z0-9_]*/.test(codeLine)) {
      let header = codeLine;
      let headerEnd = i;
      while (!header.trimEnd().endsWith(':') && headerEnd + 1 < codeLines.length) {
        headerEnd++;
        header += ' ' + codeLines[headerEnd].trim();
      }
      const classMatch = header.match(/^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([\s\S]*?)\))?\s*:/);
      if (classMatch) {
        const name = classMatch[1];
        const bases = classMatch[2]
          ? splitParamsTopLevel(classMatch[2]).filter((b) => !b.includes('='))
          : undefined;
        const { decorators, firstLine } = collectDecorators(i);

        const sym: SymbolInfo = {
          id: generateSymbolId(name, 'class'),
          name,
          kind: 'class',
          startLine: firstLine,
          endLine: headerEnd + 1,
          isExported: !name.startsWith('_'),
          decorators: decorators.length > 0 ? decorators : undefined,
          heritage: bases && bases.length > 0 ? { extends: bases } : undefined,
        };
        symbols.push(sym);
        scopeStack.push({
          symbol: sym,
          indent,
          startIndex: i,
          awaitingDocstring: true,
          calls: new Set(),
          throws: new Set(),
        });
        i = headerEnd;
        lastNonEmptyLine = headerEnd + 1;
        continue;
      }
    }

    // ── Function / Method definition (supports multi-line signatures) ─────
    if (/^\s*(?:async\s+)?def\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(codeLine)) {
      let header = codeLine;
      let headerEnd = i;
      let depth = 0;
      for (const ch of header) {
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
      }
      while ((depth > 0 || !header.trimEnd().endsWith(':')) && headerEnd + 1 < codeLines.length) {
        headerEnd++;
        const nextPart = codeLines[headerEnd];
        for (const ch of nextPart) {
          if (ch === '(') depth++;
          else if (ch === ')') depth--;
        }
        header += ' ' + nextPart.trim();
      }

      const defMatch = header.match(
        /^\s*(async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*?)\)\s*(?:->\s*([^:]+))?:/
      );
      if (defMatch) {
        const isAsync = Boolean(defMatch[1]);
        const name = defMatch[2];
        const params = defMatch[3] ? splitParamsTopLevel(defMatch[3]) : [];
        const returnType = defMatch[4]?.trim();

        const clsFrame = currentClassFrame();
        const callableFrame = currentCallableFrame();
        const isMethod = Boolean(clsFrame && (!callableFrame || clsFrame.indent > callableFrame.indent));
        const kind: SymbolKind = isMethod ? 'method' : 'function';
        const parentSymbol = isMethod
          ? clsFrame!.symbol.name
          : callableFrame?.symbol.name;
        const { decorators, firstLine } = collectDecorators(i);

        const sym: SymbolInfo = {
          id: generateSymbolId(name, kind, parentSymbol),
          name,
          kind,
          startLine: firstLine,
          endLine: headerEnd + 1,
          parameters: params,
          returnType,
          isExported: !isMethod && !name.startsWith('_'),
          isAsync,
          isStatic: decorators.includes('staticmethod') || undefined,
          parentSymbol,
          decorators: decorators.length > 0 ? decorators : undefined,
        };
        symbols.push(sym);
        scopeStack.push({
          symbol: sym,
          indent,
          startIndex: i,
          awaitingDocstring: true,
          calls: new Set(),
          throws: new Set(),
        });
        i = headerEnd;
        lastNonEmptyLine = headerEnd + 1;
        continue;
      }
    }

    // ── Record calls & raises inside active callable scope ────────────────
    const activeCallable = currentCallableFrame();
    if (activeCallable && indent > activeCallable.indent) {
      extractLineCallsAndThrows(codeLine, activeCallable.calls, activeCallable.throws);
      continue;
    }

    // ── Class-level property annotation / field ───────────────────────────
    const clsFrame = currentClassFrame();
    if (clsFrame && indent > clsFrame.indent && !activeCallable) {
      const propMatch = codeLine.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*([^=]+))?(?:\s*=\s*(.*))?$/);
      if (propMatch) {
        const propName = propMatch[1];
        const propType = propMatch[2]?.trim();
        const propValue = propMatch[3]?.trim();
        if (!PYTHON_KEYWORDS.has(propName) && (propType || propValue)) {
          let summary: string | undefined;
          if (propType && propValue) summary = `${propName}: ${propType} = ${propValue}`;
          else if (propType) summary = `${propName}: ${propType}`;
          else if (propValue) summary = `${propName} = ${propValue}`;

          symbols.push({
            id: generateSymbolId(propName, 'property', clsFrame.symbol.name),
            hash: computeHash(rawLine),
            name: propName,
            kind: 'property',
            startLine: i + 1,
            endLine: i + 1,
            isExported: false,
            parentSymbol: clsFrame.symbol.name,
            returnType: propType,
            summary,
          });
          continue;
        }
      }
    }

    // ── Top-level constant / variable ─────────────────────────────────────
    if (indent === 0) {
      const assignMatch = codeLine.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(?::\s*[^=]+)?\s*=\s*(.+)$/);
      if (assignMatch) {
        const name = assignMatch[1];
        if (!PYTHON_KEYWORDS.has(name)) {
          const isUpperConst = /^[A-Z_][A-Z0-9_]*$/.test(name);
          symbols.push({
            id: generateSymbolId(name, isUpperConst ? 'constant' : 'variable'),
            hash: computeHash(rawLine),
            name,
            kind: isUpperConst ? 'constant' : 'variable',
            startLine: i + 1,
            endLine: i + 1,
            isExported: !name.startsWith('_'),
          });
        }
      }
    }
  }

  while (scopeStack.length > 0) {
    closeScope(scopeStack.pop()!, lastNonEmptyLine);
  }

  return symbols;
}

/**
 * Resolves a Python import module specifier relative to the current file if relative (leading dots),
 * or converts dotted module syntax to a workspace-relative path candidate.
 */
function resolvePythonImportPath(moduleSpec: string, currentFilePath: string): {
  isLocal: boolean;
  resolvedPath?: string;
} {
  const normalizedFile = normalizePath(currentFilePath);
  const currentDir = path.posix.dirname(normalizedFile);

  // Explicit relative import: from .foo import X, from ..services.auth import Y
  if (moduleSpec.startsWith('.')) {
    const dotMatch = moduleSpec.match(/^(\.+)(.*)$/);
    if (dotMatch) {
      const dots = dotMatch[1].length;
      const rest = dotMatch[2].replace(/\./g, '/');
      let targetDir = currentDir === '.' ? '' : currentDir;
      for (let up = 1; up < dots; up++) {
        targetDir = path.posix.dirname(targetDir);
      }
      const joined = rest
        ? path.posix.join(targetDir, rest)
        : targetDir;
      return {
        isLocal: true,
        resolvedPath: normalizePath(joined).replace(/^\.\//, ''),
      };
    }
  }

  // Non-relative dotted path: keep candidate resolvedPath so graphBuilder can match
  // if a matching local .py file or package exists in the workspace.
  const dottedAsPath = moduleSpec.replace(/\./g, '/');
  return {
    isLocal: false,
    resolvedPath: dottedAsPath,
  };
}

export function extractPythonImports(content: string, filePath: string = ''): ImportInfo[] {
  const imports: ImportInfo[] = [];
  const rawLines = content.split(/\r?\n/);
  const { codeLines } = sanitizePythonSource(rawLines);
  const usedBodyTokens = new Set<string>();

  // Collect logical import statements (joining parenthesized multiline imports)
  const importStatements: string[] = [];
  for (let i = 0; i < codeLines.length; i++) {
    const trimmed = codeLines[i].trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('from ') || trimmed.startsWith('import ')) {
      let stmt = trimmed;
      if (stmt.includes('(') && !stmt.includes(')')) {
        while (i + 1 < codeLines.length && !stmt.includes(')')) {
          i++;
          stmt += ' ' + codeLines[i].trim();
        }
      }
      importStatements.push(stmt);
      continue;
    }

    const identifiers = trimmed.match(/[A-Za-z_][A-Za-z0-9_]*/g);
    if (identifiers) {
      for (const id of identifiers) {
        usedBodyTokens.add(id);
      }
    }
  }

  for (const stmt of importStatements) {
    const fromMatch = stmt.match(/^from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z0-9_.]+)\s+import\s+\(?([\s\S]*?)\)?$/);
    if (fromMatch) {
      const source = fromMatch[1];
      const specifiers = fromMatch[2]
        .split(',')
        .map((s) => {
          const clean = s.trim();
          const asMatch = clean.match(/^([A-Za-z0-9_*]+)\s+as\s+([A-Za-z0-9_]+)$/);
          return asMatch ? asMatch[2] : clean;
        })
        .filter(Boolean);

      const { isLocal, resolvedPath } = resolvePythonImportPath(source, filePath);
      const isUnused =
        specifiers.length > 0 &&
        !specifiers.includes('*') &&
        !specifiers.some((sp) => usedBodyTokens.has(sp));

      imports.push({
        source,
        specifiers,
        isDefault: false,
        isNamespace: specifiers.includes('*'),
        isLocal,
        resolvedPath,
        isUnused,
      });
      continue;
    }

    const importMatch = stmt.match(/^import\s+(.*)$/);
    if (importMatch) {
      const modules = importMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
      for (const mod of modules) {
        const asMatch = mod.match(/^([A-Za-z0-9_.]+)\s+as\s+([A-Za-z0-9_]+)$/);
        const source = asMatch ? asMatch[1] : mod;
        const alias = asMatch ? asMatch[2] : source.split('.')[0];
        const { isLocal, resolvedPath } = resolvePythonImportPath(source, filePath);

        imports.push({
          source,
          specifiers: [alias],
          isDefault: true,
          isNamespace: true,
          defaultOrNamespaceName: alias,
          isLocal,
          resolvedPath,
          isUnused: !usedBodyTokens.has(alias),
        });
      }
    }
  }

  return imports;
}

export function extractPythonExports(content: string, symbols?: SymbolInfo[]): ExportInfo[] {
  const exports: ExportInfo[] = [];

  // Check explicit __all__ = [...]
  const allMatch = content.match(/__all__\s*=\s*\[([\s\S]*?)\]/);
  if (allMatch) {
    const names = Array.from(allMatch[1].matchAll(/['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g)).map(
      (m) => m[1]
    );
    for (const name of names) {
      const matchingSym = symbols?.find((s) => s.name === name && !s.parentSymbol);
      exports.push({
        name,
        kind: matchingSym?.kind ?? 'variable',
        isDefault: false,
        isReExport: false,
      });
    }
    return exports;
  }

  // Otherwise, public top-level symbols (not starting with _) are module exports
  const syms = symbols ?? extractPythonSymbols(content, '');
  for (const sym of syms) {
    if (!sym.parentSymbol && sym.isExported && !sym.name.startsWith('_')) {
      exports.push({
        name: sym.name,
        kind: sym.kind,
        isDefault: false,
        isReExport: false,
      });
    }
  }

  return exports;
}

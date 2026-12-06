// ============================================================================
// Orchid — Graph Builder
// ============================================================================
// Constructs the dependency graph across TS/JS and Python codebases.
// Resolves relative imports, tsconfig aliases, barrel exports, Python modules,
// class inheritance, and intra-workspace call edges.
// ============================================================================

import * as path from 'path';
import { FileMetadata, GraphNode, Language, SymbolInfo } from '../types';
import { DependencyGraph } from './dependencyGraph';
import { normalizePath } from '../utils/fileUtils';
import { PathAliasConfig, resolveAliasedImportCandidates } from '../analyzer/pathAliasResolver';

const RESOLVABLE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java'];

/**
 * Builds a complete dependency graph from analyzed FileMetadata entries.
 */
export function buildGraph(
  files: FileMetadata[],
  aliasConfig?: PathAliasConfig
): DependencyGraph {
  const graph = new DependencyGraph();

  const fileByPath = new Map<string, FileMetadata>();
  // filePath -> (symbolName -> symbolNodeId)
  const fileExportedSymbols = new Map<string, Map<string, string>>();
  // symbolName -> symbolNodeId[] (for fallback when import target isn't scoped)
  const globalExportedSymbols = new Map<string, string[]>();
  // symbolNodeId -> SymbolInfo
  const symbolByNodeId = new Map<string, { file: FileMetadata; symbol: SymbolInfo }>();

  for (const file of files) {
    const normalizedPath = normalizePath(file.filePath);
    fileByPath.set(normalizedPath, file);
    fileExportedSymbols.set(normalizedPath, new Map());
  }

  // ── Phase 1: Add file nodes ──────────────────────────────────────────
  for (const file of files) {
    const normalizedPath = normalizePath(file.filePath);
    const fileNode: GraphNode = {
      id: `file:${normalizedPath}`,
      label: normalizedPath.split('/').pop() ?? normalizedPath,
      kind: 'file',
      filePath: normalizedPath,
      componentType: file.fileType,
    };
    graph.addNode(fileNode);
  }

  // ── Phase 2: Add symbol nodes & containment/export edges ─────────────
  for (const file of files) {
    const normalizedPath = normalizePath(file.filePath);
    const exportMap = fileExportedSymbols.get(normalizedPath)!;

    for (const symbol of file.symbols) {
      const isTopLevelExport =
        symbol.isExported &&
        ['class', 'function', 'react-component', 'interface', 'constant', 'variable', 'enum', 'type'].includes(symbol.kind);
      const isMember = ['method', 'property', 'getter', 'setter', 'constructor'].includes(symbol.kind);

      if (isTopLevelExport || isMember || !symbol.parentSymbol) {
        const nodeId = `symbol:${symbol.id}`;
        const symbolNode: GraphNode = {
          id: nodeId,
          label: symbol.parentSymbol ? `${symbol.parentSymbol}.${symbol.name}` : symbol.name,
          kind: symbol.kind,
          filePath: normalizedPath,
          componentType: file.fileType,
        };
        graph.addNode(symbolNode);
        symbolByNodeId.set(nodeId, { file, symbol });

        if (!symbol.parentSymbol) {
          if (symbol.isExported) {
            graph.addEdge(`file:${normalizedPath}`, nodeId, 'EXPORTS');
            exportMap.set(symbol.name, nodeId);
            if (!globalExportedSymbols.has(symbol.name)) {
              globalExportedSymbols.set(symbol.name, []);
            }
            globalExportedSymbols.get(symbol.name)!.push(nodeId);
          } else {
            graph.addEdge(`file:${normalizedPath}`, nodeId, 'CONTAINS');
          }
        } else {
          const parentSymbol = file.symbols.find((s) => s.name === symbol.parentSymbol && !s.parentSymbol);
          if (parentSymbol) {
            graph.addEdge(`symbol:${parentSymbol.id}`, nodeId, 'CONTAINS');
          }
        }
      }
    }
  }

  // ── Phase 2b: Propagate barrel re-exports (export * / export { X } from) ─
  for (const file of files) {
    const normalizedPath = normalizePath(file.filePath);
    const exportMap = fileExportedSymbols.get(normalizedPath)!;
    for (const exp of file.exports) {
      if (!exp.isReExport || !exp.reExportSource) continue;
      const reExportCandidates = computeCandidatesForImport(
        exp.reExportSource,
        normalizedPath,
        file.language,
        aliasConfig
      );
      const targetPath = resolveFromCandidates(reExportCandidates, fileByPath);
      if (!targetPath) continue;

      const targetMap = fileExportedSymbols.get(targetPath);
      if (!targetMap) continue;

      if (exp.name === '*') {
        for (const [symName, symId] of targetMap.entries()) {
          if (!exportMap.has(symName)) {
            exportMap.set(symName, symId);
          }
        }
      } else if (targetMap.has(exp.name)) {
        exportMap.set(exp.name, targetMap.get(exp.name)!);
      }
    }
  }

  // Track resolved local import map per file for accurate call resolution
  // filePath -> Map<localIdentifierOrModule, { targetFilePath: string; targetSymbolId?: string }>
  const fileImportBindings = new Map<
    string,
    Map<string, { targetFilePath: string; targetSymbolId?: string }>
  >();

  // ── Phase 3: Add import & usage edges ────────────────────────────────
  for (const file of files) {
    const normalizedPath = normalizePath(file.filePath);
    const sourceFileId = `file:${normalizedPath}`;
    const bindings = new Map<string, { targetFilePath: string; targetSymbolId?: string }>();
    fileImportBindings.set(normalizedPath, bindings);

    for (const imp of file.imports) {
      const candidates: string[] = [];
      if (imp.resolvedPath) {
        candidates.push(normalizePath(imp.resolvedPath));
      }
      candidates.push(
        ...computeCandidatesForImport(
          imp.source,
          normalizedPath,
          file.language,
          aliasConfig
        )
      );

      const targetPath = resolveFromCandidates(candidates, fileByPath);
      if (!targetPath) {
        continue;
      }

      // Mark Python/alias imports that matched a real workspace file as local!
      imp.isLocal = true;
      imp.resolvedPath = targetPath;

      const targetFileId = `file:${targetPath}`;
      graph.addEdge(sourceFileId, targetFileId, 'IMPORTS');

      const targetExports = fileExportedSymbols.get(targetPath);
      for (const specifier of imp.specifiers) {
        let resolvedSymbolId = targetExports?.get(specifier);
        if (!resolvedSymbolId) {
          const targetFile = fileByPath.get(targetPath);
          const matchingSym = targetFile?.symbols.find(
            (s) => s.name === specifier && !s.parentSymbol
          );
          if (matchingSym) {
            resolvedSymbolId = `symbol:${matchingSym.id}`;
          }
        }

        if (resolvedSymbolId) {
          graph.addEdge(sourceFileId, resolvedSymbolId, 'USES');
          bindings.set(specifier, {
            targetFilePath: targetPath,
            targetSymbolId: resolvedSymbolId,
          });
        } else {
          bindings.set(specifier, { targetFilePath: targetPath });
        }
      }
    }
  }

  // Helper to resolve a symbol name preferring the file's actual imports first
  const resolveSymbolForFile = (
    name: string,
    filePath: string
  ): string | undefined => {
    const bindings = fileImportBindings.get(filePath);
    const bound = bindings?.get(name);
    if (bound?.targetSymbolId) {
      return bound.targetSymbolId;
    }

    const sameFileSym = fileExportedSymbols.get(filePath)?.get(name);
    if (sameFileSym) {
      return sameFileSym;
    }

    const fileMeta = fileByPath.get(filePath);
    const localNonExport = fileMeta?.symbols.find(
      (s) => s.name === name && !s.parentSymbol
    );
    if (localNonExport) {
      return `symbol:${localNonExport.id}`;
    }

    const globalMatches = globalExportedSymbols.get(name);
    if (globalMatches && globalMatches.length === 1) {
      return globalMatches[0];
    }

    return undefined;
  };

  // ── Phase 4: Add inheritance edges ───────────────────────────────────
  for (const file of files) {
    const normalizedPath = normalizePath(file.filePath);
    for (const symbol of file.symbols) {
      if (symbol.heritage?.extends) {
        for (const parent of symbol.heritage.extends) {
          const parentId = resolveSymbolForFile(parent, normalizedPath);
          if (parentId) {
            graph.addEdge(`symbol:${symbol.id}`, parentId, 'EXTENDS');
          }
        }
      }
      if (symbol.heritage?.implements) {
        for (const iface of symbol.heritage.implements) {
          const ifaceId = resolveSymbolForFile(iface, normalizedPath);
          if (ifaceId) {
            graph.addEdge(`symbol:${symbol.id}`, ifaceId, 'IMPLEMENTS');
          }
        }
      }
    }
  }

  // ── Phase 5: Add AST call edges ──────────────────────────────────────
  for (const file of files) {
    const normalizedPath = normalizePath(file.filePath);
    const bindings = fileImportBindings.get(normalizedPath);

    for (const symbol of file.symbols) {
      if (!symbol.calls || symbol.calls.length === 0) continue;
      const callerNodeId = `symbol:${symbol.id}`;

      for (const call of symbol.calls) {
        // 1. Direct call: fn(...)
        if (!call.includes('.')) {
          const targetId = resolveSymbolForFile(call, normalizedPath);
          if (targetId && targetId !== callerNodeId) {
            graph.addEdge(callerNodeId, targetId, 'CALLS');
          }
          continue;
        }

        // 2. Class property call: this.prop.method() or Python self.prop.method()
        if (call.startsWith('this.') || call.startsWith('self.')) {
          const prefixLen = call.startsWith('this.') ? 5 : 5;
          const parts = call.slice(prefixLen).split('.');

          if (parts.length === 1 && symbol.parentSymbol) {
            // Direct method on same class: this.helper() / self.helper()
            const sameClassMethod = file.symbols.find(
              (s) => s.parentSymbol === symbol.parentSymbol && s.name === parts[0]
            );
            if (sameClassMethod) {
              graph.addEdge(callerNodeId, `symbol:${sameClassMethod.id}`, 'CALLS');
            }
            continue;
          }

          if (parts.length >= 2 && symbol.parentSymbol) {
            const [propName, methodName] = parts;
            const prop = file.symbols.find(
              (s) =>
                s.parentSymbol === symbol.parentSymbol &&
                s.name === propName &&
                s.kind === 'property'
            );
            if (prop?.returnType) {
              const targetClassType = prop.returnType.replace(/[^a-zA-Z0-9_]/g, '');
              const targetClassId = resolveSymbolForFile(targetClassType, normalizedPath);
              if (targetClassId) {
                const targetEntry = symbolByNodeId.get(targetClassId);
                const targetMethod = targetEntry?.file.symbols.find(
                  (s) => s.parentSymbol === targetClassType && s.name === methodName
                );
                if (targetMethod) {
                  graph.addEdge(callerNodeId, `symbol:${targetMethod.id}`, 'CALLS');
                }
              }
            }
          }
          continue;
        }

        // 3. Qualified call: ImportedObj.method(), module.func(), db.query()
        const dotParts = call.split('.');
        const baseObject = dotParts[0];
        const memberName = dotParts[dotParts.length - 1];

        const binding = bindings?.get(baseObject);
        if (binding) {
          const targetFile = fileByPath.get(binding.targetFilePath);
          if (targetFile) {
            // Check method on class/object inside target file
            const memberSym = targetFile.symbols.find(
              (s) =>
                (s.parentSymbol === baseObject && s.name === memberName) ||
                (!s.parentSymbol && s.name === memberName)
            );
            if (memberSym) {
              graph.addEdge(callerNodeId, `symbol:${memberSym.id}`, 'CALLS');
              continue;
            }
          }
          if (binding.targetSymbolId) {
            graph.addEdge(callerNodeId, binding.targetSymbolId, 'CALLS');
            continue;
          }
        }

        // Fallback: same-file object method or unambiguous global class.method
        const sameFileMember = file.symbols.find(
          (s) => s.parentSymbol === baseObject && s.name === memberName
        );
        if (sameFileMember) {
          graph.addEdge(callerNodeId, `symbol:${sameFileMember.id}`, 'CALLS');
          continue;
        }

        const baseId = resolveSymbolForFile(baseObject, normalizedPath);
        if (baseId) {
          const baseEntry = symbolByNodeId.get(baseId);
          const methodSym = baseEntry?.file.symbols.find(
            (s) => s.parentSymbol === baseObject && s.name === memberName
          );
          graph.addEdge(
            callerNodeId,
            methodSym ? `symbol:${methodSym.id}` : baseId,
            'CALLS'
          );
        }
      }
    }
  }

  return graph;
}

function computeCandidatesForImport(
  source: string,
  currentFilePath: string,
  language: Language,
  aliasConfig?: PathAliasConfig
): string[] {
  const candidates: string[] = [];
  const isPython = language === 'python';

  if (source.startsWith('.') || source.startsWith('/')) {
    if (isPython && source.startsWith('.')) {
      const dotMatch = source.match(/^(\.+)(.*)$/);
      if (dotMatch) {
        const dots = dotMatch[1].length;
        const rest = dotMatch[2].replace(/\./g, '/');
        let dir = path.posix.dirname(currentFilePath);
        for (let up = 1; up < dots; up++) {
          dir = path.posix.dirname(dir);
        }
        const joined = rest ? path.posix.join(dir, rest) : dir;
        candidates.push(normalizePath(joined).replace(/^\.\//, ''));
      }
    } else {
      const dir = path.posix.dirname(currentFilePath);
      const joined = path.posix.join(dir, normalizePath(source));
      candidates.push(normalizePath(joined).replace(/^\.\//, ''));
    }
    return candidates;
  }

  if (isPython || language === 'rust' || language === 'java') {
    const asPath = source
      .replace(/^(crate|self|super)::/, '')
      .split('::{')[0]
      .replace(/::\*$/, '')
      .replace(/::/g, '/')
      .replace(/\./g, '/');
    const pathsToTry = [asPath];
    const lastSlash = asPath.lastIndexOf('/');
    if (lastSlash > 0) {
      pathsToTry.push(asPath.slice(0, lastSlash));
    }

    const parts = currentFilePath.split('/');
    for (const p of pathsToTry) {
      candidates.push(p);
      for (let prefixLen = 1; prefixLen < parts.length; prefixLen++) {
        const prefix = parts.slice(0, prefixLen).join('/');
        candidates.push(`${prefix}/${p}`);
      }
    }
    return candidates;
  }

  if (language === 'go') {
    const slashParts = source.split('/');
    candidates.push(source);
    for (let i = 1; i < slashParts.length; i++) {
      candidates.push(slashParts.slice(i).join('/'));
    }
    return candidates;
  }

  candidates.push(...resolveAliasedImportCandidates(source, aliasConfig));
  return candidates;
}

function resolveFromCandidates(
  candidates: string[],
  fileByPath: Map<string, FileMetadata>
): string | undefined {
  for (const rawCandidate of candidates) {
    const normalized = normalizePath(rawCandidate).replace(/^\.\//, '');
    if (!normalized) continue;

    if (fileByPath.has(normalized)) {
      return normalized;
    }

    // Handle ESM-style TypeScript imports where source writes `./foo.js` for `foo.ts`
    const strippedJs = normalized.replace(/\.(js|jsx|mjs|cjs)$/, '');
    if (strippedJs !== normalized) {
      for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
        if (fileByPath.has(strippedJs + ext)) {
          return strippedJs + ext;
        }
      }
    }

    for (const ext of RESOLVABLE_EXTENSIONS) {
      const withExt = normalized + ext;
      if (fileByPath.has(withExt)) {
        return withExt;
      }
    }

    for (const ext of ['.ts', '.tsx', '.js', '.jsx']) {
      const indexPath = `${normalized}/index${ext}`;
      if (fileByPath.has(indexPath)) {
        return indexPath;
      }
    }

    const pyInit = `${normalized}/__init__.py`;
    if (fileByPath.has(pyInit)) {
      return pyInit;
    }
  }

  return undefined;
}

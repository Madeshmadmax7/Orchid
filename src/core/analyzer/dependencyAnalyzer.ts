// ============================================================================
// Orchid — Dependency Analyzer
// ============================================================================
// Extracts imports, exports, dynamic imports, and require() calls from
// TypeScript/JavaScript AST. Supports relative paths AND tsconfig aliases.
// ============================================================================

import * as ts from 'typescript';
import * as path from 'path';
import { ImportInfo, ExportInfo, SymbolKind } from '../types';
import { normalizePath } from '../utils/fileUtils';
import { PathAliasConfig, resolveExplicitPathAliases } from './pathAliasResolver';

/**
 * Extracts all import declarations from a source file AST.
 */
export function extractImports(
  sourceFile: ts.SourceFile,
  filePath: string,
  aliasConfig?: PathAliasConfig
): ImportInfo[] {
  const imports: ImportInfo[] = [];
  const usedIdentifiers = new Set<string>();

  function buildImportResolution(source: string): { isLocal: boolean; resolvedPath?: string } {
    if (isLocalImport(source)) {
      return {
        isLocal: true,
        resolvedPath: resolveLocalImport(source, filePath),
      };
    }

    const aliasCandidates = resolveExplicitPathAliases(source, aliasConfig);
    if (aliasCandidates.length > 0) {
      return {
        isLocal: true,
        resolvedPath: aliasCandidates[0],
      };
    }

    return { isLocal: false, resolvedPath: undefined };
  }

  function visit(node: ts.Node): void {
    // ── Static imports: import { X } from './module' ───────────────────
    if (ts.isImportDeclaration(node) && node.moduleSpecifier) {
      const source = stripQuotes(node.moduleSpecifier.getText(sourceFile));
      const { isLocal, resolvedPath } = buildImportResolution(source);

      const importInfo: ImportInfo = {
        source,
        specifiers: [],
        isDefault: false,
        isNamespace: false,
        isLocal,
        resolvedPath,
      };

      if (node.importClause) {
        if (node.importClause.name) {
          importInfo.isDefault = true;
          importInfo.defaultOrNamespaceName = node.importClause.name.getText(sourceFile);
          importInfo.specifiers.push(importInfo.defaultOrNamespaceName);
        }

        const bindings = node.importClause.namedBindings;
        if (bindings) {
          if (ts.isNamespaceImport(bindings)) {
            importInfo.isNamespace = true;
            importInfo.defaultOrNamespaceName = bindings.name.getText(sourceFile);
            importInfo.specifiers.push(importInfo.defaultOrNamespaceName);
          } else if (ts.isNamedImports(bindings)) {
            for (const element of bindings.elements) {
              importInfo.specifiers.push(element.name.getText(sourceFile));
            }
          }
        }
      }

      imports.push(importInfo);
      return;
    }

    if (ts.isIdentifier(node)) {
      usedIdentifiers.add(node.text);
    }

    // ── Dynamic imports: import('./module') ────────────────────────────
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0
    ) {
      const arg = node.arguments[0];
      if (ts.isStringLiteral(arg)) {
        const source = arg.text;
        const { isLocal, resolvedPath } = buildImportResolution(source);
        imports.push({
          source,
          specifiers: [],
          isDefault: false,
          isNamespace: false,
          isLocal,
          resolvedPath,
        });
      }
    }

    // ── require() calls ────────────────────────────────────────────────
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments.length > 0
    ) {
      const arg = node.arguments[0];
      if (ts.isStringLiteral(arg)) {
        const source = arg.text;
        const { isLocal, resolvedPath } = buildImportResolution(source);

        // Attempt to extract variable binding name if `const x = require(...)`
        const specifiers: string[] = [];
        let defaultName: string | undefined;
        if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
          defaultName = node.parent.name.text;
          specifiers.push(defaultName);
        }

        imports.push({
          source,
          specifiers,
          isDefault: true,
          isNamespace: false,
          defaultOrNamespaceName: defaultName,
          isLocal,
          resolvedPath,
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);

  for (const imp of imports) {
    if (imp.specifiers.length > 0) {
      imp.isUnused = !imp.specifiers.some((s) => usedIdentifiers.has(s));
    } else if (imp.source) {
      imp.isUnused = false;
    }
  }

  return imports;
}

/**
 * Extracts all export declarations from a source file AST.
 */
export function extractExports(sourceFile: ts.SourceFile): ExportInfo[] {
  const exports: ExportInfo[] = [];

  function visit(node: ts.Node): void {
    if (ts.isExportDeclaration(node)) {
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        const reExportSource = node.moduleSpecifier
          ? stripQuotes(node.moduleSpecifier.getText(sourceFile))
          : undefined;
        const isReExport = Boolean(reExportSource);

        for (const element of node.exportClause.elements) {
          exports.push({
            name: element.name.getText(sourceFile),
            kind: 'variable',
            isDefault: false,
            isReExport,
            reExportSource,
          });
        }
      }

      if (!node.exportClause && node.moduleSpecifier) {
        exports.push({
          name: '*',
          kind: 'namespace',
          isDefault: false,
          isReExport: true,
          reExportSource: stripQuotes(node.moduleSpecifier.getText(sourceFile)),
        });
      }
      return;
    }

    if (ts.isExportAssignment(node)) {
      let name = '<default>';
      if (ts.isIdentifier(node.expression)) {
        name = node.expression.getText(sourceFile);
      }
      exports.push({
        name,
        kind: 'variable',
        isDefault: true,
        isReExport: false,
      });
      return;
    }

    if (hasExportKeyword(node)) {
      if (ts.isClassDeclaration(node) && node.name) {
        exports.push({
          name: node.name.getText(sourceFile),
          kind: 'class',
          isDefault: hasDefaultKeyword(node),
          isReExport: false,
        });
      } else if (ts.isFunctionDeclaration(node) && node.name) {
        exports.push({
          name: node.name.getText(sourceFile),
          kind: 'function',
          isDefault: hasDefaultKeyword(node),
          isReExport: false,
        });
      } else if (ts.isInterfaceDeclaration(node)) {
        exports.push({
          name: node.name.getText(sourceFile),
          kind: 'interface',
          isDefault: false,
          isReExport: false,
        });
      } else if (ts.isTypeAliasDeclaration(node)) {
        exports.push({
          name: node.name.getText(sourceFile),
          kind: 'type',
          isDefault: false,
          isReExport: false,
        });
      } else if (ts.isEnumDeclaration(node)) {
        exports.push({
          name: node.name.getText(sourceFile),
          kind: 'enum',
          isDefault: false,
          isReExport: false,
        });
      } else if (ts.isVariableStatement(node)) {
        for (const decl of node.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            const kind: SymbolKind =
              decl.initializer &&
              (ts.isArrowFunction(decl.initializer) ||
                ts.isFunctionExpression(decl.initializer))
                ? 'function'
                : 'variable';
            exports.push({
              name: decl.name.getText(sourceFile),
              kind,
              isDefault: false,
              isReExport: false,
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return exports;
}

export function isLocalImport(source: string): boolean {
  return source.startsWith('.') || source.startsWith('/');
}

export function resolveLocalImport(
  importSource: string,
  currentFilePath: string
): string {
  const currentDir = path.posix.dirname(normalizePath(currentFilePath));
  const resolved = path.posix.join(currentDir, normalizePath(importSource));
  return resolved.replace(/^\.\//, '');
}

function stripQuotes(text: string): string {
  return text.replace(/^['"]|['"]$/g, '');
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) {
    return false;
  }
  const modifiers = ts.getModifiers(node);
  return modifiers?.some((m) => m.kind === kind) ?? false;
}

function hasExportKeyword(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.ExportKeyword);
}

function hasDefaultKeyword(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.DefaultKeyword);
}

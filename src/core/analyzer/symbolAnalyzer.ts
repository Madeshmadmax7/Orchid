// ============================================================================
// Orchid — TypeScript / JavaScript AST Symbol Analyzer
// ============================================================================

import * as ts from 'typescript';
import { SymbolInfo, SymbolKind } from '../types';
import { computeHash, normalizePath } from '../utils/fileUtils';

const CALLABLE_KINDS = new Set<SymbolKind>([
  'function',
  'method',
  'constructor',
  'getter',
  'setter',
  'react-component',
]);

/**
 * Extracts all structural symbols, calls, throws, and JSDoc summaries
 * from a TypeScript/JavaScript source file AST.
 */
export function extractSymbols(
  sourceFile: ts.SourceFile,
  filePath: string = ''
): SymbolInfo[] {
  const symbols: SymbolInfo[] = [];
  const normalizedPath = filePath ? normalizePath(filePath) : '';

  function generateSymbolId(name: string, kind: string, parentName?: string): string {
    const parentPart = parentName ? `${parentName}.` : '';
    return `${normalizedPath}#${parentPart}${name}:${kind}`;
  }

  function pushSymbol(
    base: Omit<SymbolInfo, 'id' | 'hash' | 'calls' | 'throws'>,
    node: ts.Node
  ): void {
    const id = generateSymbolId(base.name, base.kind, base.parentSymbol);
    const hash = computeHash(node.getText(sourceFile));
    const jsDocSummary = extractJSDocSummary(node);

    const calls = CALLABLE_KINDS.has(base.kind)
      ? extractCalls(node, sourceFile)
      : undefined;

    const rawThrows = CALLABLE_KINDS.has(base.kind)
      ? extractThrows(node, sourceFile)
      : undefined;
    const throwsArray = rawThrows && rawThrows.length > 0 ? rawThrows : undefined;

    const symbolInfo: SymbolInfo = {
      ...base,
      id,
      hash,
      calls,
      throws: throwsArray,
    };
    if (jsDocSummary) {
      symbolInfo.summary = jsDocSummary;
    }
    symbols.push(symbolInfo);
  }

  function extractClassMember(member: ts.ClassElement, className: string): void {
    if (ts.isConstructorDeclaration(member)) {
      pushSymbol(
        {
          name: 'constructor',
          kind: 'constructor',
          startLine: getStartLine(member, sourceFile),
          endLine: getEndLine(member, sourceFile),
          parameters: extractParameters(member, sourceFile),
          isExported: false,
          parentSymbol: className,
        },
        member
      );
      return;
    }

    if (ts.isMethodDeclaration(member) && member.name) {
      pushSymbol(
        {
          name: member.name.getText(sourceFile),
          kind: 'method',
          startLine: getStartLine(member, sourceFile),
          endLine: getEndLine(member, sourceFile),
          parameters: extractParameters(member, sourceFile),
          returnType: extractReturnType(member, sourceFile),
          isExported: false,
          isAsync: hasAsyncModifier(member),
          isStatic: hasStaticModifier(member),
          parentSymbol: className,
          decorators: extractDecorators(member, sourceFile),
        },
        member
      );
      return;
    }

    if (ts.isPropertyDeclaration(member) && member.name) {
      const name = member.name.getText(sourceFile);
      const init = member.initializer;

      // Arrow-function class fields (e.g. handleClick = () => {}) are methods!
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
        pushSymbol(
          {
            name,
            kind: 'method',
            startLine: getStartLine(member, sourceFile),
            endLine: getEndLine(member, sourceFile),
            parameters: extractParameters(init, sourceFile),
            returnType: extractReturnType(init, sourceFile),
            isExported: false,
            isAsync: hasAsyncModifier(init),
            isStatic: hasStaticModifier(member),
            parentSymbol: className,
            decorators: extractDecorators(member, sourceFile),
          },
          member
        );
        return;
      }

      let propertyType = member.type?.getText(sourceFile);
      if (!propertyType && init && ts.isNewExpression(init)) {
        propertyType = init.expression.getText(sourceFile);
      }

      pushSymbol(
        {
          name,
          kind: 'property',
          startLine: getStartLine(member, sourceFile),
          endLine: getEndLine(member, sourceFile),
          returnType: propertyType,
          isExported: false,
          isStatic: hasStaticModifier(member),
          parentSymbol: className,
          decorators: extractDecorators(member, sourceFile),
        },
        member
      );
      return;
    }

    if (ts.isGetAccessorDeclaration(member) && member.name) {
      pushSymbol(
        {
          name: member.name.getText(sourceFile),
          kind: 'getter',
          startLine: getStartLine(member, sourceFile),
          endLine: getEndLine(member, sourceFile),
          returnType: extractReturnType(member, sourceFile),
          isExported: false,
          parentSymbol: className,
        },
        member
      );
      return;
    }

    if (ts.isSetAccessorDeclaration(member) && member.name) {
      pushSymbol(
        {
          name: member.name.getText(sourceFile),
          kind: 'setter',
          startLine: getStartLine(member, sourceFile),
          endLine: getEndLine(member, sourceFile),
          parameters: extractParameters(member, sourceFile),
          isExported: false,
          parentSymbol: className,
        },
        member
      );
    }
  }

  function visit(node: ts.Node, parentName?: string): void {
    // ── Classes ──────────────────────────────────────────────────────────
    if (ts.isClassDeclaration(node)) {
      const name = node.name?.getText(sourceFile) ?? '<anonymous>';
      pushSymbol(
        {
          name,
          kind: 'class',
          startLine: getStartLine(node, sourceFile),
          endLine: getEndLine(node, sourceFile),
          isExported: hasExportModifier(node),
          decorators: extractDecorators(node, sourceFile),
          heritage: extractHeritage(node, sourceFile),
        },
        node
      );

      for (const member of node.members) {
        extractClassMember(member, name);
      }
      return;
    }

    // ── Function declarations ────────────────────────────────────────────
    if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.getText(sourceFile);
      const isReactComponent = hasJsxReturn(node);

      pushSymbol(
        {
          name,
          kind: isReactComponent ? 'react-component' : 'function',
          startLine: getStartLine(node, sourceFile),
          endLine: getEndLine(node, sourceFile),
          parameters: extractParameters(node, sourceFile),
          returnType: extractReturnType(node, sourceFile),
          isExported: hasExportModifier(node),
          isAsync: hasAsyncModifier(node),
          decorators: extractDecorators(node, sourceFile),
          parentSymbol: parentName,
        },
        node
      );
      return;
    }

    // ── Variable statements (functions, objects, constants) ──────────────
    if (ts.isVariableStatement(node)) {
      const isExported = hasExportModifier(node);
      const isConst = (node.declarationList.flags & ts.NodeFlags.Const) !== 0;

      for (const decl of node.declarationList.declarations) {
        if (ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) && decl.initializer) {
          const name = decl.name.getText(sourceFile);
          const init = decl.initializer;

          if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
            const isReactComponent = hasJsxReturn(init);
            // Arrow functions / function expressions are always 'function' (or 'react-component'),
            // even when bound with `const`, so calls/throws/graph edges work properly.
            pushSymbol(
              {
                name,
                kind: isReactComponent ? 'react-component' : 'function',
                startLine: getStartLine(node, sourceFile),
                endLine: getEndLine(node, sourceFile),
                parameters: extractParameters(init, sourceFile),
                returnType: extractReturnType(init, sourceFile),
                isExported,
                isAsync: hasAsyncModifier(init),
                parentSymbol: parentName,
              },
              decl
            );
          } else if (ts.isObjectLiteralExpression(init)) {
            pushSymbol(
              {
                name,
                kind: isConst ? 'constant' : 'variable',
                startLine: getStartLine(decl, sourceFile),
                endLine: getEndLine(decl, sourceFile),
                isExported,
                parentSymbol: parentName,
              },
              decl
            );

            for (const prop of init.properties) {
              if (ts.isMethodDeclaration(prop) && prop.name) {
                pushSymbol(
                  {
                    name: prop.name.getText(sourceFile),
                    kind: 'method',
                    startLine: getStartLine(prop, sourceFile),
                    endLine: getEndLine(prop, sourceFile),
                    parameters: extractParameters(prop, sourceFile),
                    returnType: extractReturnType(prop, sourceFile),
                    isExported: false,
                    isAsync: hasAsyncModifier(prop),
                    parentSymbol: name,
                    decorators: extractDecorators(prop, sourceFile),
                  },
                  prop
                );
              } else if (
                ts.isPropertyAssignment(prop) &&
                prop.name &&
                (ts.isArrowFunction(prop.initializer) || ts.isFunctionExpression(prop.initializer))
              ) {
                const fnInit = prop.initializer;
                pushSymbol(
                  {
                    name: prop.name.getText(sourceFile),
                    kind: 'method',
                    startLine: getStartLine(prop, sourceFile),
                    endLine: getEndLine(prop, sourceFile),
                    parameters: extractParameters(fnInit, sourceFile),
                    returnType: extractReturnType(fnInit, sourceFile),
                    isExported: false,
                    isAsync: hasAsyncModifier(fnInit),
                    parentSymbol: name,
                  },
                  prop
                );
              }
            }
          } else {
            pushSymbol(
              {
                name,
                kind: isConst ? 'constant' : 'variable',
                startLine: getStartLine(decl, sourceFile),
                endLine: getEndLine(decl, sourceFile),
                returnType: decl.type?.getText(sourceFile),
                isExported,
                parentSymbol: parentName,
              },
              decl
            );
          }
        }
      }
      return;
    }

    // ── Interfaces ───────────────────────────────────────────────────────
    if (ts.isInterfaceDeclaration(node)) {
      pushSymbol(
        {
          name: node.name.getText(sourceFile),
          kind: 'interface',
          startLine: getStartLine(node, sourceFile),
          endLine: getEndLine(node, sourceFile),
          isExported: hasExportModifier(node),
          heritage: extractInterfaceHeritage(node, sourceFile),
        },
        node
      );
      return;
    }

    // ── Type Aliases ─────────────────────────────────────────────────────
    if (ts.isTypeAliasDeclaration(node)) {
      pushSymbol(
        {
          name: node.name.getText(sourceFile),
          kind: 'type',
          startLine: getStartLine(node, sourceFile),
          endLine: getEndLine(node, sourceFile),
          isExported: hasExportModifier(node),
        },
        node
      );
      return;
    }

    // ── Enums ────────────────────────────────────────────────────────────
    if (ts.isEnumDeclaration(node)) {
      pushSymbol(
        {
          name: node.name.getText(sourceFile),
          kind: 'enum',
          startLine: getStartLine(node, sourceFile),
          endLine: getEndLine(node, sourceFile),
          isExported: hasExportModifier(node),
        },
        node
      );
      return;
    }

    // ── Modules / Namespaces ─────────────────────────────────────────────
    if (ts.isModuleDeclaration(node) && node.name) {
      pushSymbol(
        {
          name: node.name.getText(sourceFile),
          kind: 'namespace',
          startLine: getStartLine(node, sourceFile),
          endLine: getEndLine(node, sourceFile),
          isExported: hasExportModifier(node),
        },
        node
      );
    }

    ts.forEachChild(node, (child) => visit(child, parentName));
  }

  visit(sourceFile);
  return symbols;
}

// ============================================================================
// AST Helper Functions
// ============================================================================

function extractJSDocSummary(node: ts.Node): string | undefined {
  const targetNode = ts.isVariableDeclaration(node) ? node.parent.parent : node;
  const jsDocArray = (targetNode as { jsDoc?: Array<{ comment?: string | Array<{ text?: string }> }> }).jsDoc;

  if (jsDocArray && Array.isArray(jsDocArray) && jsDocArray.length > 0) {
    const lastDoc = jsDocArray[jsDocArray.length - 1];
    let comment = '';
    if (typeof lastDoc.comment === 'string') {
      comment = lastDoc.comment;
    } else if (Array.isArray(lastDoc.comment)) {
      comment = lastDoc.comment.map((c) => c.text ?? '').join('');
    }

    if (comment) {
      comment = comment.replace(/\r?\n/g, ' ').trim();
      const sentenceMatch = comment.match(/^.*?[.?!](?:\s|$)/);
      return sentenceMatch ? sentenceMatch[0].trim() : comment;
    }
  }
  return undefined;
}

function extractCalls(node: ts.Node, sourceFile: ts.SourceFile): string[] {
  const calls = new Set<string>();

  function visit(child: ts.Node): void {
    if (ts.isCallExpression(child) || ts.isNewExpression(child)) {
      const expr = child.expression;
      if (ts.isPropertyAccessExpression(expr)) {
        const obj = expr.expression.getText(sourceFile);
        const prop = expr.name.getText(sourceFile);
        calls.add(obj === 'this' ? `this.${prop}` : `${obj}.${prop}`);
      } else if (ts.isIdentifier(expr)) {
        calls.add(expr.text);
      }
    }
    ts.forEachChild(child, visit);
  }

  ts.forEachChild(node, visit);
  return Array.from(calls);
}

function extractThrows(node: ts.Node, sourceFile: ts.SourceFile): string[] {
  const throwsList = new Set<string>();

  function visit(child: ts.Node): void {
    if (ts.isThrowStatement(child) && child.expression) {
      const expr = child.expression;
      if (ts.isNewExpression(expr)) {
        if (expr.arguments && expr.arguments.length > 0) {
          const arg = expr.arguments[0];
          if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
            throwsList.add(arg.text);
          } else {
            throwsList.add(expr.expression.getText(sourceFile));
          }
        } else {
          throwsList.add(expr.expression.getText(sourceFile));
        }
      } else if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        throwsList.add(expr.text);
      }
    }
    ts.forEachChild(child, visit);
  }

  ts.forEachChild(node, visit);
  return Array.from(throwsList);
}

function getStartLine(node: ts.Node, sourceFile: ts.SourceFile): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function getEndLine(node: ts.Node, sourceFile: ts.SourceFile): number {
  return sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) {
    return false;
  }
  const modifiers = ts.getModifiers(node);
  return modifiers?.some((m) => m.kind === kind) ?? false;
}

function hasExportModifier(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.ExportKeyword);
}

function hasAsyncModifier(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.AsyncKeyword);
}

function hasStaticModifier(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.StaticKeyword);
}

function extractParameters(
  node: ts.FunctionLikeDeclaration,
  sourceFile: ts.SourceFile
): string[] {
  return node.parameters.map((p) => {
    const paramName = p.name.getText(sourceFile);
    const paramType = p.type ? `: ${p.type.getText(sourceFile)}` : '';
    return `${paramName}${paramType}`;
  });
}

function extractReturnType(
  node: ts.FunctionLikeDeclaration,
  sourceFile: ts.SourceFile
): string | undefined {
  return node.type ? node.type.getText(sourceFile) : undefined;
}

function extractDecorators(
  node: ts.Node,
  sourceFile: ts.SourceFile
): string[] | undefined {
  if (!ts.canHaveDecorators(node)) {
    return undefined;
  }
  const decorators = ts.getDecorators(node);
  if (!decorators || decorators.length === 0) {
    return undefined;
  }
  return decorators.map((d) => {
    if (ts.isCallExpression(d.expression)) {
      return d.expression.expression.getText(sourceFile);
    }
    return d.expression.getText(sourceFile);
  });
}

function extractHeritage(
  node: ts.ClassDeclaration,
  sourceFile: ts.SourceFile
): SymbolInfo['heritage'] | undefined {
  if (!node.heritageClauses || node.heritageClauses.length === 0) {
    return undefined;
  }

  const heritage: SymbolInfo['heritage'] = {};
  for (const clause of node.heritageClauses) {
    const names = clause.types.map((t) => t.expression.getText(sourceFile));
    if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
      heritage.extends = names;
    } else if (clause.token === ts.SyntaxKind.ImplementsKeyword) {
      heritage.implements = names;
    }
  }
  return Object.keys(heritage).length > 0 ? heritage : undefined;
}

function extractInterfaceHeritage(
  node: ts.InterfaceDeclaration,
  sourceFile: ts.SourceFile
): SymbolInfo['heritage'] | undefined {
  if (!node.heritageClauses || node.heritageClauses.length === 0) {
    return undefined;
  }

  const heritage: SymbolInfo['heritage'] = {};
  for (const clause of node.heritageClauses) {
    if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
      heritage.extends = clause.types.map((t) => t.expression.getText(sourceFile));
    }
  }
  return Object.keys(heritage).length > 0 ? heritage : undefined;
}

function hasJsxReturn(node: ts.Node): boolean {
  let foundJsx = false;

  function checkNode(n: ts.Node): void {
    if (foundJsx) {
      return;
    }
    if (
      ts.isJsxElement(n) ||
      ts.isJsxSelfClosingElement(n) ||
      ts.isJsxFragment(n)
    ) {
      foundJsx = true;
      return;
    }
    if (ts.isParenthesizedExpression(n)) {
      ts.forEachChild(n, checkNode);
      return;
    }
    if (ts.isReturnStatement(n) && n.expression) {
      checkNode(n.expression);
      return;
    }
    ts.forEachChild(n, checkNode);
  }

  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    node.body &&
    !ts.isBlock(node.body)
  ) {
    checkNode(node.body);
  } else {
    ts.forEachChild(node, checkNode);
  }

  return foundJsx;
}

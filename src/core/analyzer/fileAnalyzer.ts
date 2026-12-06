// ============================================================================
// Orchid — File Analyzer
// ============================================================================
// Orchestrates analysis of a single source file into FileMetadata.
// ============================================================================

import * as ts from 'typescript';
import { FileMetadata, Language } from '../types';
import { CustomComponentRule } from '../config/orchidConfig';
import { extractSymbols } from './symbolAnalyzer';
import { extractImports, extractExports } from './dependencyAnalyzer';
import { classifyComponent } from './componentClassifier';
import { computeHash, countLinesOfCode, normalizePath } from '../utils/fileUtils';
import { getScriptKind } from '../utils/languageDetector';
import {
  extractPythonSymbols,
  extractPythonImports,
  extractPythonExports,
} from './pythonAnalyzer';
import {
  extractBraceLanguageSymbols,
  extractBraceLanguageImports,
  extractBraceLanguageExports,
} from './braceLanguageAnalyzer';
import { PathAliasConfig } from './pathAliasResolver';

export interface AnalyzeFileOptions {
  aliasConfig?: PathAliasConfig;
  customComponentRules?: CustomComponentRule[];
}

/**
 * Analyzes a single source file and returns structured FileMetadata.
 */
export function analyzeFile(
  filePath: string,
  content: string,
  language: Language,
  options?: AnalyzeFileOptions
): FileMetadata {
  const normalizedPath = normalizePath(filePath);
  let symbols;
  let imports;
  let exports;

  if (language === 'python') {
    symbols = extractPythonSymbols(content, normalizedPath);
    imports = extractPythonImports(content, normalizedPath);
    exports = extractPythonExports(content, symbols);
  } else if (language === 'go' || language === 'rust' || language === 'java') {
    symbols = extractBraceLanguageSymbols(content, normalizedPath, language);
    imports = extractBraceLanguageImports(content, language);
    exports = extractBraceLanguageExports(symbols);
  } else {
    const scriptKind = getScriptKind(language);
    const sourceFile = ts.createSourceFile(
      normalizedPath,
      content,
      ts.ScriptTarget.Latest,
      true,
      scriptKind as ts.ScriptKind
    );

    symbols = extractSymbols(sourceFile, normalizedPath);
    imports = extractImports(sourceFile, normalizedPath, options?.aliasConfig);
    exports = extractExports(sourceFile);
  }

  const fileType = classifyComponent(
    normalizedPath,
    symbols,
    options?.customComponentRules
  );

  return {
    filePath: normalizedPath,
    language,
    fileType,
    symbols,
    imports,
    exports,
    hash: computeHash(content),
    lastAnalyzed: Date.now(),
    loc: countLinesOfCode(content),
    charCount: content.length,
  };
}

/**
 * Checks if file content has changed relative to an existing hash.
 */
export function hasFileChanged(content: string, existingHash: string): boolean {
  return computeHash(content) !== existingHash;
}

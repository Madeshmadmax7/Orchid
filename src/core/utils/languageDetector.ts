// ============================================================================
// Orchid — Language Detector
// ============================================================================

import * as path from 'path';
import { Language, LANGUAGE_MAP, SUPPORTED_EXTENSIONS } from '../types';

/**
 * Detects the programming language of a file based on its extension.
 */
export function detectLanguage(filePath: string): Language {
  const ext = path.extname(filePath).toLowerCase();
  return LANGUAGE_MAP[ext] ?? 'unknown';
}

/**
 * Checks if a file extension is supported for analysis.
 */
export function isSupportedFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_EXTENSIONS.includes(ext);
}

/**
 * Maps internal Language to VS Code language ID.
 */
export function toVSCodeLanguageId(language: Language): string {
  switch (language) {
    case 'typescript':
    case 'javascript':
    case 'typescriptreact':
    case 'javascriptreact':
    case 'python':
    case 'go':
    case 'rust':
    case 'java':
      return language;
    default:
      return 'plaintext';
  }
}

/**
 * Returns TypeScript ScriptKind numeric value for ts.createSourceFile.
 */
export function getScriptKind(language: Language): number {
  // ts.ScriptKind: Unknown=0, JS=1, JSX=2, TS=3, TSX=4
  switch (language) {
    case 'typescript':
      return 3;
    case 'typescriptreact':
      return 4;
    case 'javascript':
      return 1;
    case 'javascriptreact':
      return 2;
    default:
      return 0;
  }
}

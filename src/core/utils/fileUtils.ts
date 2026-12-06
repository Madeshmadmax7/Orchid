// ============================================================================
// Orchid — File & Identifier Utilities
// ============================================================================

import * as crypto from 'crypto';

/**
 * Computes truncated SHA-256 hash of content for change detection.
 */
export function computeHash(content: string): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/**
 * Converts a workspace-relative path to a safe flat storage filename.
 */
export function pathToStorageKey(relativePath: string): string {
  return relativePath
    .replace(/[/\\]/g, '__')
    .replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Normalizes path separators to POSIX forward slashes.
 */
export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

/**
 * Extracts file name without extension.
 */
export function fileBaseName(filePath: string): string {
  const parts = normalizePath(filePath).split('/');
  const fileName = parts[parts.length - 1] ?? '';
  const dotIndex = fileName.lastIndexOf('.');
  return dotIndex > 0 ? fileName.slice(0, dotIndex) : fileName;
}

/**
 * Counts non-empty lines of code.
 */
export function countLinesOfCode(content: string): number {
  return content.split('\n').filter((line) => line.trim().length > 0).length;
}

/**
 * Splits a code identifier or path string into lowercase semantic sub-tokens.
 * Handles camelCase, PascalCase, acronyms (HTTPClient -> http, client),
 * snake_case, kebab-case, dots, and slashes.
 */
export function splitIdentifier(input: string): string[] {
  if (!input) {
    return [];
  }

  // Insert spaces on camelCase/PascalCase/acronym boundaries, then split non-alphanumeric
  const expanded = input
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');

  return expanded
    .split(/[^a-zA-Z0-9]+/)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length > 0);
}

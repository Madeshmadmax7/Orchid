// ============================================================================
// Orchid — Dynamic Ignore Patterns
// ============================================================================
// Supports configurable exclusions plus dynamic parsing of workspace
// .gitignore and .orchidignore files.
// ============================================================================

import { SUPPORTED_EXTENSIONS } from '../types';
import {
  DEFAULT_EXCLUDE_DIRECTORIES,
  DEFAULT_EXCLUDE_FILE_PATTERNS,
  OrchidConfig,
} from '../config/orchidConfig';
import { normalizePath } from './fileUtils';

export interface DynamicIgnoreRules {
  directories: string[];
  filePatterns: string[];
  pathGlobs: string[];
}

/**
 * Parses a .gitignore or .orchidignore file into normalized ignore rules.
 * Negated patterns ('!') are currently skipped for directory pruning safety.
 */
export function parseIgnoreFile(content: string): DynamicIgnoreRules {
  const directories: string[] = [];
  const filePatterns: string[] = [];
  const pathGlobs: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) {
      continue;
    }

    const cleaned = line.replace(/^\/+/, '');
    if (cleaned.endsWith('/')) {
      const dir = cleaned.slice(0, -1);
      if (dir && !dir.includes('/') && !dir.includes('*')) {
        directories.push(dir);
      } else if (dir) {
        pathGlobs.push(`${dir}/**`);
      }
      continue;
    }

    if (!cleaned.includes('/')) {
      if (cleaned.includes('*')) {
        filePatterns.push(cleaned);
      } else if (cleaned.includes('.')) {
        filePatterns.push(cleaned);
      } else {
        // Could be a folder or exact filename like "build" or "coverage"
        directories.push(cleaned);
        filePatterns.push(cleaned);
      }
    } else {
      pathGlobs.push(cleaned);
    }
  }

  return { directories, filePatterns, pathGlobs };
}

/**
 * Merges config exclusions with parsed dynamic ignore rules.
 */
export function mergeIgnoreRules(
  config?: Pick<OrchidConfig['analysis'], 'excludeDirectories' | 'excludeFilePatterns'>,
  extra?: DynamicIgnoreRules
): DynamicIgnoreRules {
  const dirSet = new Set<string>([
    ...(config?.excludeDirectories ?? DEFAULT_EXCLUDE_DIRECTORIES),
    ...(extra?.directories ?? []),
  ]);
  const fileSet = new Set<string>([
    ...(config?.excludeFilePatterns ?? DEFAULT_EXCLUDE_FILE_PATTERNS),
    ...(extra?.filePatterns ?? []),
  ]);
  const pathSet = new Set<string>(extra?.pathGlobs ?? []);

  return {
    directories: Array.from(dirSet),
    filePatterns: Array.from(fileSet),
    pathGlobs: Array.from(pathSet),
  };
}

/**
 * Builds VS Code glob pattern to exclude ignored directories and file patterns.
 */
export function buildExcludeGlob(rules?: DynamicIgnoreRules): string {
  const merged = rules ?? mergeIgnoreRules();
  const dirPatterns = merged.directories.map((dir) => `**/${dir}/**`);
  const filePatterns = merged.filePatterns.map((p) => `**/${p}`);
  const pathPatterns = merged.pathGlobs.map((p) =>
    p.startsWith('**/') ? p : `**/${p}`
  );
  return `{${[...dirPatterns, ...filePatterns, ...pathPatterns].join(',')}}`;
}

/**
 * Builds VS Code include glob dynamically from SUPPORTED_EXTENSIONS.
 */
export function buildIncludeGlob(extensions: string[] = SUPPORTED_EXTENSIONS): string {
  const exts = extensions.map((e) => e.replace(/^\./, ''));
  return `**/*.{${exts.join(',')}}`;
}

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '<<GLOBSTAR>>')
    .replace(/\*/g, '[^/]*')
    .replace(/<<GLOBSTAR>>/g, '.*');
  return new RegExp(`^${escaped}$`);
}

/**
 * Checks whether a workspace-relative path should be ignored.
 */
export function shouldIgnore(relativePath: string, rules?: DynamicIgnoreRules): boolean {
  const merged = rules ?? mergeIgnoreRules();
  const normalized = normalizePath(relativePath).replace(/^\/+/, '');
  const parts = normalized.split('/').filter(Boolean);
  const trailingSlash = normalized.endsWith('/');

  const dirParts = trailingSlash ? parts : parts.slice(0, -1);
  for (const part of dirParts) {
    if (merged.directories.includes(part)) {
      return true;
    }
  }

  if (!trailingSlash && parts.length > 0) {
    const fileName = parts[parts.length - 1];
    // Also ignore if file name itself matches an ignored directory (edge case)
    if (merged.directories.includes(fileName)) {
      return true;
    }
    for (const pattern of merged.filePatterns) {
      if (pattern.includes('*')) {
        if (globToRegex(pattern).test(fileName)) {
          return true;
        }
      } else if (fileName === pattern) {
        return true;
      }
    }
  }

  for (const glob of merged.pathGlobs) {
    if (globToRegex(glob).test(normalized)) {
      return true;
    }
  }

  return false;
}

// ============================================================================
// Orchid — Dynamic Path Alias Resolver
// ============================================================================
// Parses tsconfig.json / jsconfig.json compilerOptions (baseUrl + paths)
// so non-relative workspace imports like "@/services/auth" resolve locally.
// ============================================================================

import * as ts from 'typescript';
import * as path from 'path';
import { normalizePath } from '../utils/fileUtils';

export interface PathAliasConfig {
  baseUrl?: string;
  paths: Array<{
    prefix: string;
    suffix: string;
    targets: Array<{ prefix: string; suffix: string }>;
  }>;
}

/**
 * Parses tsconfig.json or jsconfig.json content into an alias resolution table.
 */
export function parseTsConfigAliases(
  configContent: string,
  configDirRelative: string = ''
): PathAliasConfig {
  const parsed = ts.parseConfigFileTextToJson('tsconfig.json', configContent);
  const compilerOptions = parsed.config?.compilerOptions ?? {};

  const rawBaseUrl: string | undefined = compilerOptions.baseUrl;
  const normalizedConfigDir = normalizePath(configDirRelative).replace(/^\/+|\/+$/g, '');
  const baseUrl = rawBaseUrl
    ? normalizePath(path.posix.join(normalizedConfigDir || '.', rawBaseUrl)).replace(/^\.\//, '')
    : normalizedConfigDir || undefined;

  const rawPaths: Record<string, string[]> = compilerOptions.paths ?? {};
  const paths: PathAliasConfig['paths'] = [];

  for (const [pattern, targetList] of Object.entries(rawPaths)) {
    if (!Array.isArray(targetList) || targetList.length === 0) {
      continue;
    }

    const starIdx = pattern.indexOf('*');
    const prefix = starIdx >= 0 ? pattern.slice(0, starIdx) : pattern;
    const suffix = starIdx >= 0 ? pattern.slice(starIdx + 1) : '';

    const targets = targetList.map((target) => {
      const tStar = target.indexOf('*');
      const tPrefix = tStar >= 0 ? target.slice(0, tStar) : target;
      const tSuffix = tStar >= 0 ? target.slice(tStar + 1) : '';
      return { prefix: tPrefix, suffix: tSuffix };
    });

    paths.push({ prefix, suffix, targets });
  }

  // Prefer more specific prefixes first
  paths.sort((a, b) => b.prefix.length - a.prefix.length);

  return { baseUrl, paths };
}

/**
 * Resolves explicit `compilerOptions.paths` alias rules (e.g. `@/* -> src/*`).
 * Does NOT treat bare `baseUrl` fallbacks as guaranteed local imports because
 * external npm packages (e.g. `axios`) look identical without checking disk/index.
 */
export function resolveExplicitPathAliases(
  importSource: string,
  aliasConfig?: PathAliasConfig
): string[] {
  if (!aliasConfig) {
    return [];
  }

  const candidates: string[] = [];
  const basePrefix =
    aliasConfig.baseUrl && aliasConfig.baseUrl !== '.'
      ? aliasConfig.baseUrl.replace(/\/+$/, '')
      : '';

  for (const rule of aliasConfig.paths) {
    if (importSource.startsWith(rule.prefix) && importSource.endsWith(rule.suffix)) {
      const wildcardMatch = importSource.slice(
        rule.prefix.length,
        importSource.length - rule.suffix.length
      );
      for (const target of rule.targets) {
        const mapped = `${target.prefix}${wildcardMatch}${target.suffix}`;
        const joined = basePrefix ? path.posix.join(basePrefix, mapped) : mapped;
        candidates.push(normalizePath(joined).replace(/^\.\//, ''));
      }
    }
  }

  return candidates;
}

/**
 * Resolves all candidate paths for an import using explicit `paths` rules AND
 * `baseUrl`-relative fallbacks (verified against known workspace files by GraphBuilder).
 */
export function resolveAliasedImportCandidates(
  importSource: string,
  aliasConfig?: PathAliasConfig
): string[] {
  if (!aliasConfig) {
    return [];
  }

  const candidates = resolveExplicitPathAliases(importSource, aliasConfig);
  const basePrefix =
    aliasConfig.baseUrl && aliasConfig.baseUrl !== '.'
      ? aliasConfig.baseUrl.replace(/\/+$/, '')
      : '';

  if (
    candidates.length === 0 &&
    aliasConfig.baseUrl &&
    !importSource.startsWith('.') &&
    !importSource.startsWith('/')
  ) {
    const joined = basePrefix
      ? path.posix.join(basePrefix, importSource)
      : importSource;
    candidates.push(normalizePath(joined).replace(/^\.\//, ''));
  }

  return candidates;
}

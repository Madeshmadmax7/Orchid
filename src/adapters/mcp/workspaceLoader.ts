// ============================================================================
// Orchid — Pure Node Workspace Loader (for MCP & CLI)
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { FileMetadata } from '../../core/types';
import { OrchidConfig, DEFAULT_ORCHID_CONFIG } from '../../core/config/orchidConfig';
import { analyzeFile } from '../../core/analyzer/fileAnalyzer';
import { PathAliasConfig, parseTsConfigAliases } from '../../core/analyzer/pathAliasResolver';
import { ProjectIndex } from '../../core/knowledge/projectIndex';
import { DependencyGraph } from '../../core/graph/dependencyGraph';
import { buildGraph } from '../../core/graph/graphBuilder';
import {
  DynamicIgnoreRules,
  mergeIgnoreRules,
  parseIgnoreFile,
  shouldIgnore,
} from '../../core/utils/ignorePatterns';
import { detectLanguage, isSupportedFile } from '../../core/utils/languageDetector';
import { normalizePath } from '../../core/utils/fileUtils';

export interface LoadedWorkspace {
  workspaceRoot: string;
  index: ProjectIndex;
  graph: DependencyGraph;
  aliasConfig?: PathAliasConfig;
}

function loadIgnoreRules(workspaceRoot: string, config: OrchidConfig): DynamicIgnoreRules {
  let extra: DynamicIgnoreRules = { directories: [], filePatterns: [], pathGlobs: [] };
  const files = config.analysis.respectGitignore
    ? ['.gitignore', '.orchidignore']
    : ['.orchidignore'];

  for (const name of files) {
    const full = path.join(workspaceRoot, name);
    if (fs.existsSync(full)) {
      const parsed = parseIgnoreFile(fs.readFileSync(full, 'utf-8'));
      extra = {
        directories: [...extra.directories, ...parsed.directories],
        filePatterns: [...extra.filePatterns, ...parsed.filePatterns],
        pathGlobs: [...extra.pathGlobs, ...parsed.pathGlobs],
      };
    }
  }
  return mergeIgnoreRules(config.analysis, extra);
}

function loadAliases(workspaceRoot: string): PathAliasConfig | undefined {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    const full = path.join(workspaceRoot, name);
    if (fs.existsSync(full)) {
      try {
        return parseTsConfigAliases(fs.readFileSync(full, 'utf-8'), '');
      } catch {
        // Ignore invalid json
      }
    }
  }
  return undefined;
}

export function loadWorkspaceFromDisk(
  workspaceRoot: string,
  config: OrchidConfig = DEFAULT_ORCHID_CONFIG
): LoadedWorkspace {
  const absRoot = path.resolve(workspaceRoot);
  const ignoreRules = loadIgnoreRules(absRoot, config);
  const aliasConfig = loadAliases(absRoot);

  const metas: FileMetadata[] = [];

  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = normalizePath(path.relative(absRoot, fullPath));

      if (entry.isDirectory()) {
        if (!shouldIgnore(relPath + '/', ignoreRules)) {
          walk(fullPath);
        }
      } else if (entry.isFile() && isSupportedFile(fullPath)) {
        if (!shouldIgnore(relPath, ignoreRules)) {
          try {
            const content = fs.readFileSync(fullPath, 'utf-8');
            const meta = analyzeFile(relPath, content, detectLanguage(fullPath), {
              aliasConfig,
              customComponentRules: config.analysis.customComponentRules,
            });
            metas.push(meta);
          } catch {
            // Skip unreadable file
          }
        }
      }
    }
  };

  walk(absRoot);

  const index = new ProjectIndex();
  index.build(metas);
  const graph = buildGraph(metas, aliasConfig);

  return { workspaceRoot: absRoot, index, graph, aliasConfig };
}

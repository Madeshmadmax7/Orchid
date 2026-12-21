// ============================================================================
// Orchid — Compact Project Manifest Builder
// ============================================================================
// Generates a single, ultra-compact JSON intelligence map on every parse/index
// so both Orchid and external AI agents can understand the entire repository
// structure, exports, active/unused imports, and import edges in one read.
// ============================================================================

import {
  ManifestFileEntry,
  ProjectManifest,
  SCHEMA_VERSION,
} from '../types';
import { ProjectIndex } from './projectIndex';
import { DependencyGraph } from '../graph/dependencyGraph';

/**
 * Builds a deterministic, compact ProjectManifest from the current index & graph.
 */
export function buildProjectManifest(
  projectName: string,
  index: ProjectIndex,
  graph: DependencyGraph
): ProjectManifest {
  const sortedPaths = index.getAllFilePaths().slice().sort((a, b) => a.localeCompare(b));
  const files: Record<string, ManifestFileEntry> = {};
  let totalLoc = 0;

  for (const fp of sortedPaths) {
    const meta = index.getFile(fp);
    if (!meta) continue;
    totalLoc += meta.loc;

    const symbols = meta.symbols
      .filter((s) => s.kind !== 'property' || s.isExported)
      .map((s) => (s.parentSymbol ? `${s.parentSymbol}.${s.name}` : s.name));

    const exports = meta.exports.map((e) =>
      e.isDefault ? `default:${e.name}` : e.name
    );

    const activeLocalDeps = meta.imports
      .filter((i) => i.isLocal && !i.isUnused)
      .map((i) => i.source);

    const unusedLocalDeps = meta.imports
      .filter((i) => i.isLocal && i.isUnused)
      .map((i) => i.source);

    const entry: ManifestFileEntry = {
      t: meta.fileType,
      l: meta.language,
      loc: meta.loc,
      s: symbols,
      e: exports,
      d: activeLocalDeps,
    };

    if (unusedLocalDeps.length > 0) {
      entry.u = unusedLocalDeps;
    }
    if (meta.summary) {
      entry.sum = meta.summary;
    }

    files[fp] = entry;
  }

  const edges: Array<[string, string]> = [];
  const seenEdges = new Set<string>();
  for (const edge of graph.getAllEdges()) {
    if (edge.type !== 'IMPORTS') continue;
    const from = edge.source.replace(/^file:/, '');
    const to = edge.target.replace(/^file:/, '');
    const key = `${from}->${to}`;
    if (!seenEdges.has(key)) {
      seenEdges.add(key);
      edges.push([from, to]);
    }
  }
  edges.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));

  return {
    version: SCHEMA_VERSION,
    project: projectName,
    generatedAt: Date.now(),
    stats: {
      files: sortedPaths.length,
      symbols: index.totalSymbols,
      edges: edges.length,
      loc: totalLoc,
    },
    tree: sortedPaths,
    files,
    edges,
  };
}

/**
 * Serializes a manifest densely (compact single-line JSON) for minimal token cost.
 */
export function serializeManifestCompact(manifest: ProjectManifest): string {
  return JSON.stringify(manifest);
}

/**
 * Serializes a manifest with lightweight indentation for human inspection.
 */
export function serializeManifestReadable(manifest: ProjectManifest): string {
  return JSON.stringify(manifest, null, 2);
}

/**
 * Renders a compact indented folder tree from sorted workspace-relative paths.
 */
export function renderCompactTree(paths: string[], maxEntries: number = 250): string {
  const sorted = paths.slice().sort((a, b) => a.localeCompare(b));
  const shown = sorted.slice(0, maxEntries);
  const lines = shown.map((p) => `- ${p}`);
  if (sorted.length > maxEntries) {
    lines.push(`- ... (+${sorted.length - maxEntries} more files)`);
  }
  return lines.join('\n');
}

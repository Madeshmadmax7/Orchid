// ============================================================================
// Orchid — Graph Retriever
// ============================================================================

import { DependencyGraph } from '../graph/dependencyGraph';
import { ProjectIndex } from '../knowledge/projectIndex';
import { RetrievalQuery, RetrievedContext } from '../types';
import { generateFileSummary, generateSymbolSummary } from '../analyzer/componentSummarizer';
import { SymbolResolver } from './symbolResolver';

export class GraphRetriever {
  private symbolResolver: SymbolResolver;

  constructor(
    private graph: DependencyGraph,
    private projectIndex: ProjectIndex,
    private traceMaxDepth: number = 5
  ) {
    this.symbolResolver = new SymbolResolver(projectIndex);
  }

  retrieve(query: RetrievalQuery): RetrievedContext[] {
    if (query.intent === 'TRACE') {
      return this.retrievePath(query);
    }

    const contexts: RetrievedContext[] = [];
    const seen = new Set<string>();
    const seedsWithDepth = new Map<string, number>();

    // 1. Explicitly targeted files
    for (const targetFile of query.targetFiles) {
      for (const filePath of this.projectIndex.getAllFilePaths()) {
        if (filePath.toLowerCase().endsWith(targetFile.toLowerCase())) {
          seedsWithDepth.set(`file:${filePath}`, 1);
        }
      }
    }

    // 2. Explicitly targeted symbols
    for (const targetSymbol of query.targetSymbols) {
      let searchName = targetSymbol;
      let parentFilter: string | undefined;

      if (targetSymbol.includes('.')) {
        const parts = targetSymbol.split('.');
        searchName = parts[parts.length - 1];
        parentFilter = parts[parts.length - 2];
      }

      const matches = this.projectIndex.getSymbol(searchName);
      for (const match of matches) {
        if (parentFilter) {
          const fileMeta = this.projectIndex.getFile(match.filePath);
          const parentLower = parentFilter.toLowerCase();
          const hasParentContext =
            match.filePath.toLowerCase().includes(parentLower) ||
            (fileMeta &&
              fileMeta.symbols.some((s) => s.name.toLowerCase().includes(parentLower)));
          if (!hasParentContext) continue;
        }

        const symbolId = `symbol:${match.symbolInfo.id}`;
        seedsWithDepth.set(symbolId, 2);

        const skipFileSeed = query.intent === 'DEPENDENTS';
        if (!skipFileSeed && !seedsWithDepth.has(`file:${match.filePath}`)) {
          seedsWithDepth.set(`file:${match.filePath}`, 1);
        }
      }
    }

    // 3. Keyword matches
    for (const keyword of query.keywords) {
      const matches = this.projectIndex.searchSymbols(keyword);
      for (const match of matches) {
        const symbolId = `symbol:${match.symbolInfo.id}`;
        if (!seedsWithDepth.has(symbolId)) {
          seedsWithDepth.set(symbolId, 1);
        }
      }
    }

    // Traverse from seeds
    for (const [seed, depth] of seedsWithDepth.entries()) {
      if (!this.graph.hasNode(seed)) {
        continue;
      }

      const skipSeedFile =
        query.intent === 'DEPENDENTS' || query.intent === 'DEPENDENCIES';
      if (seed.startsWith('file:')) {
        if (!skipSeedFile) {
          this.addFileContext(seed.replace('file:', ''), 1.0, contexts, seen);
        }
      } else if (seed.startsWith('symbol:')) {
        this.addSymbolContext(
          seed.replace('symbol:', ''),
          skipSeedFile ? 0.5 : 1.0,
          contexts,
          seen
        );
      }

      if (depth === 0) continue;

      if (
        query.intent === 'DEPENDENCIES' ||
        query.intent === 'EXPLAIN' ||
        query.intent === 'GENERAL' ||
        query.intent === 'ERROR_VALIDATION'
      ) {
        const deps = this.graph.getTransitiveDependencies(seed, depth);
        for (const dep of deps) {
          const score = 0.8 - 0.1 * depth;
          if (dep.startsWith('file:')) {
            this.addFileContext(dep.replace('file:', ''), score, contexts, seen);
          } else if (dep.startsWith('symbol:')) {
            this.addSymbolContext(dep.replace('symbol:', ''), score, contexts, seen);
          }
        }
      }

      if (
        query.intent === 'DEPENDENTS' ||
        query.intent === 'CALLERS' ||
        query.intent === 'USAGE' ||
        query.intent === 'EXPLAIN' ||
        query.intent === 'GENERAL' ||
        query.intent === 'ERROR_VALIDATION'
      ) {
        const dependents = this.graph.getTransitiveDependents(seed, depth);
        for (const dep of dependents) {
          const score = 0.6 - 0.1 * depth;
          if (dep.startsWith('file:')) {
            this.addFileContext(dep.replace('file:', ''), score, contexts, seen);
          } else if (dep.startsWith('symbol:')) {
            this.addSymbolContext(dep.replace('symbol:', ''), score, contexts, seen);
          }
        }
      }
    }

    return contexts;
  }

  private retrievePath(query: RetrievalQuery): RetrievedContext[] {
    const contexts: RetrievedContext[] = [];
    const seen = new Set<string>();

    const sourceSymbols = query.sourceSymbols ?? [];
    const targetSymbols = query.targetSymbols ?? [];

    const resolvedSources = this.symbolResolver.resolve(sourceSymbols, true);
    const resolvedTargets = this.symbolResolver.resolve(targetSymbols, true);

    if (resolvedSources.length > 0 && resolvedTargets.length > 0) {
      const sourceId = resolvedSources[0].graphNodeId;
      const targetId = resolvedTargets[0].graphNodeId;

      let graphPath = this.graph.findPath(sourceId, targetId, this.traceMaxDepth);

      if (!graphPath) {
        const srcFilePath = resolvedSources[0].location.filePath;
        const tgtFilePath = resolvedTargets[0].location.filePath;
        graphPath = this.graph.findPath(
          `file:${srcFilePath}`,
          `file:${tgtFilePath}`,
          this.traceMaxDepth
        );
      }

      if (graphPath) {
        const stepScore = 1.0 / graphPath.length;
        for (let i = 0; i < graphPath.length; i++) {
          const nodeId = graphPath[i];
          const score = 1.0 - i * stepScore * 0.5;
          if (nodeId.startsWith('symbol:')) {
            this.addSymbolContext(nodeId.replace('symbol:', ''), score, contexts, seen);
          } else if (nodeId.startsWith('file:')) {
            this.addFileContext(nodeId.replace('file:', ''), score, contexts, seen);
          }
        }
        return contexts;
      }
    }

    const sources =
      resolvedSources.length > 0
        ? resolvedSources
        : this.symbolResolver.resolve(query.targetSymbols, true);

    for (const resolved of sources) {
      this.addSymbolContext(resolved.location.symbolInfo.id, 0.8, contexts, seen);
      const deps = this.graph.getTransitiveDependencies(resolved.graphNodeId, 2);
      for (const dep of deps) {
        if (dep.startsWith('symbol:')) {
          this.addSymbolContext(dep.replace('symbol:', ''), 0.6, contexts, seen);
        } else if (dep.startsWith('file:')) {
          this.addFileContext(dep.replace('file:', ''), 0.5, contexts, seen);
        }
      }
    }

    return contexts;
  }

  private addSymbolContext(
    symbolId: string,
    score: number,
    contexts: RetrievedContext[],
    seen: Set<string>
  ): void {
    const match = this.projectIndex.getSymbolById(symbolId);
    if (!match) return;

    const id = `symbol:${match.symbolInfo.id}`;
    if (seen.has(id)) return;
    seen.add(id);

    const fileMeta = this.projectIndex.getFile(match.filePath);
    contexts.push({
      id,
      type: 'symbol',
      content: fileMeta
        ? generateSymbolSummary(match.symbolInfo, fileMeta.symbols, fileMeta)
        : match.symbolInfo.name,
      relevanceScore: score,
      filePath: match.filePath,
      metadata: { kind: match.symbolInfo.kind },
      symbolInfo: match.symbolInfo,
      fileMeta,
    });
  }

  private addFileContext(
    filePath: string,
    score: number,
    contexts: RetrievedContext[],
    seen: Set<string>
  ): void {
    const id = `file:${filePath}`;
    if (seen.has(id)) return;

    const fileMeta = this.projectIndex.getFile(filePath);
    if (!fileMeta) return;

    seen.add(id);
    contexts.push({
      id,
      type: 'file',
      content: generateFileSummary(fileMeta),
      relevanceScore: score,
      filePath,
      metadata: { fileType: fileMeta.fileType },
      fileMeta,
    });
  }
}

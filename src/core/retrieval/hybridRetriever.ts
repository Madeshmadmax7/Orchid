// ============================================================================
// Orchid — Hybrid Retriever
// ============================================================================

import { RetrievalQuery, RetrievedContext } from '../types';
import { SymbolRetriever } from './symbolRetriever';
import { GraphRetriever } from './graphRetriever';
import { SemanticRetriever } from './semanticRetriever';
import { SymbolResolver } from './symbolResolver';
import { ProjectIndex } from '../knowledge/projectIndex';
import { generateFileSummary } from '../analyzer/componentSummarizer';

export class HybridRetriever {
  private symbolResolver: SymbolResolver;
  private projectIndex: ProjectIndex;
  private semanticRetriever: SemanticRetriever;

  constructor(
    private symbolRetriever: SymbolRetriever,
    private graphRetriever: GraphRetriever,
    semanticRetriever?: SemanticRetriever,
    projectIndex?: ProjectIndex
  ) {
    this.projectIndex = projectIndex ?? symbolRetriever.projectIndex;
    this.semanticRetriever = semanticRetriever ?? new SemanticRetriever(this.projectIndex);
    this.semanticRetriever.setProjectIndex(this.projectIndex);
    this.symbolResolver = new SymbolResolver(this.projectIndex);
  }

  retrieve(query: RetrievalQuery): RetrievedContext[] {
    query.resolvedTargetIds = new Set<string>();

    if (query.targetSymbols.length > 0) {
      const resolved = this.symbolResolver.resolve(query.targetSymbols, true);
      for (const r of resolved) {
        query.resolvedTargetIds.add(r.graphNodeId);
      }
    }

    if (query.keywords.length > 0) {
      const resolvedKw = this.symbolResolver.resolve(query.keywords, true);
      for (const r of resolvedKw) {
        if (
          r.confidence === 'exact-qualified' ||
          r.confidence === 'exact-name' ||
          r.confidence === 'exact-kind'
        ) {
          query.resolvedTargetIds.add(r.graphNodeId);
        }
      }
    }

    const symbolContexts = this.symbolRetriever.retrieve(query);
    const graphContexts = this.graphRetriever.retrieve(query);
    const semanticContexts = this.semanticRetriever.retrieve(query);

    const merged = new Map<string, RetrievedContext>();
    for (const ctx of symbolContexts) this.mergeContext(merged, ctx);
    for (const ctx of graphContexts) this.mergeContext(merged, ctx);
    for (const ctx of semanticContexts) this.mergeContext(merged, ctx);

    const results = Array.from(merged.values());

    // Broad / Repo-Wide Overview Fallback:
    // For PROJECT_WIDE refactors (e.g. "split into folders") or zero-match queries with no
    // explicit target, return ALL indexed files sorted deterministically instead of 3 random files.
    const hasExplicitTarget =
      query.targetSymbols.length > 0 || query.targetFiles.length > 0;
    const isProjectWide = query.intent === 'PROJECT_WIDE' && !hasExplicitTarget;

    if ((isProjectWide || (results.length === 0 && !hasExplicitTarget)) && this.projectIndex) {
      const existingFileIds = new Set(
        results.filter((r) => r.type === 'file').map((r) => r.filePath)
      );
      const priorityRank = (t: string): number =>
        t === 'main' ? 0 : t === 'controller' || t === 'gateway' || t === 'handler' ? 1 : t === 'service' ? 2 : 3;

      const sortedFiles = this.projectIndex
        .getAllFiles()
        .slice()
        .sort((a, b) => {
          const pDiff = priorityRank(a.fileType) - priorityRank(b.fileType);
          if (pDiff !== 0) return pDiff;
          return a.filePath.localeCompare(b.filePath);
        });

      for (const file of sortedFiles) {
        if (existingFileIds.has(file.filePath)) continue;
        const score =
          file.fileType === 'main'
            ? 0.85
            : priorityRank(file.fileType) <= 2
              ? 0.72
              : 0.6;
        results.push({
          id: `file:${file.filePath}`,
          type: 'file',
          content: generateFileSummary(file),
          relevanceScore: score,
          filePath: file.filePath,
          metadata: { fileType: file.fileType, source: 'project-wide' },
          fileMeta: file,
        });
      }
    }

    return results.sort((a, b) => {
      if (b.relevanceScore !== a.relevanceScore) {
        return b.relevanceScore - a.relevanceScore;
      }
      return a.filePath.localeCompare(b.filePath);
    });
  }

  private mergeContext(
    mergedMap: Map<string, RetrievedContext>,
    newCtx: RetrievedContext
  ): void {
    const existing = mergedMap.get(newCtx.id);
    if (existing) {
      existing.relevanceScore = Math.min(
        1.0,
        existing.relevanceScore + newCtx.relevanceScore * 0.5
      );
      if (newCtx.content.length > existing.content.length) {
        existing.content = newCtx.content;
      }
      existing.metadata = { ...existing.metadata, ...newCtx.metadata };
    } else {
      mergedMap.set(newCtx.id, { ...newCtx });
    }
  }
}

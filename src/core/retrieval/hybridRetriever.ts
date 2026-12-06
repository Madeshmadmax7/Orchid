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

    // Broad Project Overview Fallback: only when retrieval finds nothing AND no explicit target was named
    const hasExplicitTarget =
      query.targetSymbols.length > 0 || query.targetFiles.length > 0;
    if (results.length === 0 && !hasExplicitTarget && this.projectIndex) {
      const allFiles = this.projectIndex.getAllFiles();
      let fallbackFiles = allFiles.filter((f) => f.fileType === 'main');
      if (fallbackFiles.length === 0) {
        fallbackFiles = allFiles.slice(0, 3);
      }

      for (const file of fallbackFiles) {
        results.push({
          id: `file:${file.filePath}`,
          type: 'file',
          content: generateFileSummary(file),
          relevanceScore: 0.6,
          filePath: file.filePath,
          metadata: { fileType: file.fileType },
          fileMeta: file,
        });
      }
    }

    return results.sort((a, b) => b.relevanceScore - a.relevanceScore);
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

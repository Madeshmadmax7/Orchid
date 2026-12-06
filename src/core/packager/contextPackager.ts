// ============================================================================
// Orchid — Smart Context Packager
// ============================================================================
// Packages AST-compressed architecture maps, dependency graphs, blast radius,
// and exact token-budgeted source snippets into Markdown or XML for pasting
// into any AI assistant (Claude, ChatGPT, Cursor, Copilot) or serving via MCP.
// ============================================================================

import { RetrievedContext, RetrievalQuery } from '../types';
import { OrchidConfig, DEFAULT_ORCHID_CONFIG } from '../config/orchidConfig';
import { ProjectIndex } from '../knowledge/projectIndex';
import { DependencyGraph } from '../graph/dependencyGraph';
import { ArchitectureAuditor } from '../graph/architectureAuditor';
import { QueryRouter } from '../retrieval/queryRouter';
import { SymbolRetriever } from '../retrieval/symbolRetriever';
import { GraphRetriever } from '../retrieval/graphRetriever';
import { SemanticRetriever } from '../retrieval/semanticRetriever';
import { HybridRetriever } from '../retrieval/hybridRetriever';
import { ContextRanker } from '../retrieval/contextRanker';
import { ContextCompressor } from '../retrieval/contextCompressor';
import { CallFrequencyAnalyzer } from '../retrieval/callFrequencyAnalyzer';
import { generateFileSummary, generateSymbolSummary } from '../analyzer/componentSummarizer';

export type ContextPackFormat = 'markdown' | 'xml';

export interface ContextPackRequest {
  query?: string;
  targetFiles?: string[];
  targetSymbols?: string[];
  maxTokens?: number;
  format?: ContextPackFormat;
  includeSnippets?: boolean;
  includeBlastRadius?: boolean;
  readSource?: (filePath: string) => string | undefined;
}

export interface ContextPackResult {
  content: string;
  format: ContextPackFormat;
  tokenCount: number;
  rawFilesTokenCount: number;
  reductionPct: number;
  includedFiles: string[];
  includedSymbols: string[];
  snippetCount: number;
}

interface SourceSnippet {
  filePath: string;
  label: string;
  startLine: number;
  endLine: number;
  code: string;
}

export class ContextPackager {
  constructor(
    private index: ProjectIndex,
    private graph: DependencyGraph,
    private config: OrchidConfig = DEFAULT_ORCHID_CONFIG
  ) {}

  package(req: ContextPackRequest): ContextPackResult {
    const format: ContextPackFormat = req.format ?? 'markdown';
    const maxTokens = Math.max(500, req.maxTokens ?? this.config.ai.maxContextTokens);
    const includeSnippets = req.includeSnippets ?? true;
    const includeBlastRadius = req.includeBlastRadius ?? true;

    const callFilter = new CallFrequencyAnalyzer(
      this.index,
      this.config.analysis.callFrequencyThreshold,
      this.config.analysis.ignoredCalls,
      this.config.analysis.maxEffectsPerSymbol
    );

    const queryRouter = new QueryRouter(
      this.index,
      this.config.retrieval.customSynonyms,
      this.config.retrieval.enableDynamicCooccurrence
    );

    const effectiveQueryText = this.buildQueryText(req);
    const parsedQuery: RetrievalQuery = queryRouter.parseQuery(effectiveQueryText);
    if (req.targetFiles?.length) {
      for (const f of req.targetFiles) {
        if (!parsedQuery.targetFiles.includes(f)) {
          parsedQuery.targetFiles.push(f);
        }
      }
    }
    if (req.targetSymbols?.length) {
      for (const s of req.targetSymbols) {
        if (!parsedQuery.targetSymbols.includes(s)) {
          parsedQuery.targetSymbols.push(s);
        }
      }
    }
    parsedQuery.maxResults = this.config.retrieval.maxResults;

    let ranked: RetrievedContext[] = [];
    if (parsedQuery.targetFiles.length > 0 && !req.query && !req.targetSymbols?.length) {
      ranked = this.collectExplicitFileContexts(parsedQuery.targetFiles, callFilter);
    } else {
      const hybrid = new HybridRetriever(
        new SymbolRetriever(this.index),
        new GraphRetriever(this.graph, this.index, this.config.retrieval.traceMaxDepth),
        new SemanticRetriever(this.index),
        this.index
      );
      const ranker = new ContextRanker(this.index);
      ranked = ranker.rank(hybrid.retrieve(parsedQuery), parsedQuery);
    }

    // Reserve up to ~55% of budget for architectural summary map when snippets are enabled
    const mapBudget = includeSnippets ? Math.floor(maxTokens * 0.55) : maxTokens;
    const compressor = new ContextCompressor(
      callFilter,
      this.config.analysis.maxEffectsPerSymbol
    );
    const compressed = compressor.compress(ranked, mapBudget, parsedQuery.intent);

    // Optional Blast Radius section for primary target
    let impactSection = '';
    if (includeBlastRadius) {
      const primaryNodeId = this.findPrimaryNodeId(parsedQuery, ranked);
      if (primaryNodeId) {
        const impact = ArchitectureAuditor.analyzeImpact(
          primaryNodeId,
          this.index,
          this.graph,
          3
        );
        if (impact.impactedFiles.length > 0) {
          impactSection =
            `Target: ${impact.targetLabel} (Risk: ${impact.riskLevel.toUpperCase()})\n` +
            `Direct Dependents: ${impact.directDependents.map((d) => d.label).slice(0, 8).join(', ') || 'None'}\n` +
            `Impacted Files (${impact.impactedFiles.length}): ${impact.impactedFiles.slice(0, 12).join(', ')}`;
        }
      }
    }

    // Collect source code snippets within remaining token budget
    const snippets: SourceSnippet[] = [];
    let usedTokens =
      compressed.tokenCount + Math.ceil((impactSection.length + 120) / 4);

    if (includeSnippets && req.readSource) {
      const fileCache = new Map<string, string[]>();
      const seenRanges = new Set<string>();

      const getLines = (fp: string): string[] | undefined => {
        if (!fileCache.has(fp)) {
          const raw = req.readSource!(fp);
          if (raw === undefined) return undefined;
          fileCache.set(fp, raw.split(/\r?\n/));
        }
        return fileCache.get(fp);
      };

      for (const ctx of ranked) {
        if (usedTokens >= maxTokens - 60) break;

        if (ctx.type === 'symbol' && ctx.symbolInfo && ctx.filePath) {
          const lines = getLines(ctx.filePath);
          if (!lines) continue;

          const start = Math.max(1, ctx.symbolInfo.startLine);
          const end = Math.min(lines.length, ctx.symbolInfo.endLine);
          const rangeKey = `${ctx.filePath}:${start}-${end}`;
          if (seenRanges.has(rangeKey)) continue;
          seenRanges.add(rangeKey);

          const code = lines.slice(start - 1, end).join('\n');
          const snippetTokens = Math.ceil(code.length / 4) + 15;
          if (usedTokens + snippetTokens > maxTokens) continue;

          snippets.push({
            filePath: ctx.filePath,
            label: ctx.symbolInfo.parentSymbol
              ? `${ctx.symbolInfo.parentSymbol}.${ctx.symbolInfo.name}`
              : ctx.symbolInfo.name,
            startLine: start,
            endLine: end,
            code,
          });
          usedTokens += snippetTokens;
        } else if (ctx.type === 'file' && ctx.filePath && snippets.length < 4) {
          const lines = getLines(ctx.filePath);
          if (!lines) continue;
          const end = Math.min(lines.length, 60);
          const rangeKey = `${ctx.filePath}:1-${end}`;
          if (seenRanges.has(rangeKey)) continue;
          seenRanges.add(rangeKey);

          const code = lines.slice(0, end).join('\n');
          const snippetTokens = Math.ceil(code.length / 4) + 15;
          if (usedTokens + snippetTokens > maxTokens) continue;

          snippets.push({
            filePath: ctx.filePath,
            label: ctx.filePath,
            startLine: 1,
            endLine: end,
            code,
          });
          usedTokens += snippetTokens;
        }
      }
    }

    const includedFilesSet = new Set<string>();
    const includedSymbolsSet = new Set<string>();
    for (const ctx of ranked) {
      if (ctx.filePath && compressed.text.includes(ctx.filePath)) {
        includedFilesSet.add(ctx.filePath);
      }
      if (ctx.symbolInfo && compressed.text.includes(ctx.symbolInfo.name)) {
        includedSymbolsSet.add(
          ctx.symbolInfo.parentSymbol
            ? `${ctx.symbolInfo.parentSymbol}.${ctx.symbolInfo.name}`
            : ctx.symbolInfo.name
        );
      }
    }
    for (const s of snippets) {
      includedFilesSet.add(s.filePath);
    }

    const includedFiles = Array.from(includedFilesSet);
    const includedSymbols = Array.from(includedSymbolsSet);

    let rawChars = 0;
    for (const fp of includedFiles) {
      const meta = this.index.getFile(fp);
      if (meta) {
        rawChars += meta.charCount ?? meta.loc * 35;
      }
    }
    const rawFilesTokenCount = Math.ceil(rawChars / 4);

    const content =
      format === 'xml'
        ? this.renderXml(req.query ?? effectiveQueryText, compressed.text, impactSection, snippets)
        : this.renderMarkdown(req.query ?? effectiveQueryText, compressed.text, impactSection, snippets);

    const tokenCount = Math.ceil(content.length / 4);
    const reductionPct =
      rawFilesTokenCount > 0
        ? Number((((rawFilesTokenCount - tokenCount) / rawFilesTokenCount) * 100).toFixed(1))
        : 0;

    return {
      content,
      format,
      tokenCount,
      rawFilesTokenCount,
      reductionPct,
      includedFiles,
      includedSymbols,
      snippetCount: snippets.length,
    };
  }

  private buildQueryText(req: ContextPackRequest): string {
    if (req.query?.trim()) return req.query.trim();
    const parts: string[] = [];
    if (req.targetSymbols?.length) parts.push(...req.targetSymbols);
    if (req.targetFiles?.length) parts.push(...req.targetFiles);
    return parts.join(' ') || 'project overview';
  }

  private collectExplicitFileContexts(
    targetFiles: string[],
    callFilter: CallFrequencyAnalyzer
  ): RetrievedContext[] {
    const contexts: RetrievedContext[] = [];
    const seen = new Set<string>();

    for (const tf of targetFiles) {
      for (const fp of this.index.getAllFilePaths()) {
        if (fp === tf || fp.endsWith(tf)) {
          const meta = this.index.getFile(fp);
          if (!meta) continue;

          if (!seen.has(`file:${fp}`)) {
            seen.add(`file:${fp}`);
            contexts.push({
              id: `file:${fp}`,
              type: 'file',
              content: generateFileSummary(meta),
              relevanceScore: 1.0,
              filePath: fp,
              fileMeta: meta,
            });
          }

          for (const sym of meta.symbols) {
            const symId = `symbol:${sym.id}`;
            if (!seen.has(symId)) {
              seen.add(symId);
              contexts.push({
                id: symId,
                type: 'symbol',
                content: generateSymbolSummary(sym, meta.symbols, meta, callFilter),
                relevanceScore: 0.95,
                filePath: fp,
                symbolInfo: sym,
                fileMeta: meta,
              });
            }
          }

          // Include direct dependencies & dependents for complete architectural slice
          const neighbors = [
            ...this.graph.getDirectDependencies(`file:${fp}`),
            ...this.graph.getDirectDependents(`file:${fp}`),
          ];
          for (const nId of neighbors) {
            if (!nId.startsWith('file:') || seen.has(nId)) continue;
            const neighborPath = nId.replace('file:', '');
            const neighborMeta = this.index.getFile(neighborPath);
            if (neighborMeta) {
              seen.add(nId);
              contexts.push({
                id: nId,
                type: 'file',
                content: generateFileSummary(neighborMeta),
                relevanceScore: 0.7,
                filePath: neighborPath,
                fileMeta: neighborMeta,
              });
            }
          }
        }
      }
    }

    return contexts;
  }

  private findPrimaryNodeId(
    query: RetrievalQuery,
    ranked: RetrievedContext[]
  ): string | undefined {
    if (query.resolvedTargetIds && query.resolvedTargetIds.size > 0) {
      return Array.from(query.resolvedTargetIds)[0];
    }
    if (query.targetFiles.length > 0) {
      const match = this.index
        .getAllFilePaths()
        .find((fp) => fp === query.targetFiles[0] || fp.endsWith(query.targetFiles[0]));
      if (match) return `file:${match}`;
    }
    const top = ranked[0];
    if (!top) return undefined;
    return top.type === 'symbol' && top.symbolInfo
      ? `symbol:${top.symbolInfo.id}`
      : `file:${top.filePath}`;
  }

  private renderMarkdown(
    task: string,
    compressedMap: string,
    impactSection: string,
    snippets: SourceSnippet[]
  ): string {
    const sections: string[] = [
      `# Orchid Context Pack`,
      `**Focus:** ${task}`,
      '',
      compressedMap,
    ];

    if (impactSection) {
      sections.push('', '## Blast Radius & Impact', impactSection);
    }

    if (snippets.length > 0) {
      sections.push('', '## Key Source Snippets');
      for (const s of snippets) {
        const ext = s.filePath.split('.').pop() ?? '';
        sections.push(
          `### \`${s.filePath}\` — \`${s.label}\` (L${s.startLine}-${s.endLine})`,
          '```' + ext,
          s.code,
          '```'
        );
      }
    }

    return sections.join('\n');
  }

  private renderXml(
    task: string,
    compressedMap: string,
    impactSection: string,
    snippets: SourceSnippet[]
  ): string {
    const esc = (s: string): string =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const lines: string[] = [
      `<orchid_context>`,
      `  <focus>${esc(task)}</focus>`,
      `  <architecture_map>`,
      compressedMap,
      `  </architecture_map>`,
    ];

    if (impactSection) {
      lines.push(`  <blast_radius>`, impactSection, `  </blast_radius>`);
    }

    if (snippets.length > 0) {
      lines.push(`  <source_snippets>`);
      for (const s of snippets) {
        lines.push(
          `    <snippet file="${esc(s.filePath)}" symbol="${esc(s.label)}" lines="${s.startLine}-${s.endLine}">`,
          s.code,
          `    </snippet>`
        );
      }
      lines.push(`  </source_snippets>`);
    }

    lines.push(`</orchid_context>`);
    return lines.join('\n');
  }
}

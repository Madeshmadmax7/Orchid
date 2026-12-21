// ============================================================================
// Orchid — Smart Context Packager
// ============================================================================
// Packages AST-compressed architecture maps, dependency graphs, blast radius,
// and exact token-budgeted source snippets into Markdown or XML for pasting
// into any AI assistant (Claude, ChatGPT, Cursor, Copilot) or serving via MCP.
// ============================================================================

import { RetrievedContext, RetrievalQuery, QueryIntent } from '../types';
import { OrchidConfig, DEFAULT_ORCHID_CONFIG } from '../config/orchidConfig';
import { ProjectIndex } from '../knowledge/projectIndex';
import {
  buildProjectManifest,
  renderCompactTree,
} from '../knowledge/manifestBuilder';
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
  /** Optional path to the persistent JSON manifest file (referenced in header for external AI tools) */
  manifestPath?: string;
  /** Optional project name for manifest header */
  projectName?: string;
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
  totalIndexedFiles: number;
  intent: QueryIntent;
  isProjectWide: boolean;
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

    const manifest = buildProjectManifest(
      req.projectName ?? 'workspace',
      this.index,
      this.graph
    );
    const totalIndexedFiles = manifest.stats.files;
    const isProjectWide =
      parsedQuery.intent === 'PROJECT_WIDE' ||
      (ranked.length > 0 &&
        ranked.every((c) => c.metadata?.source === 'project-wide'));

    // Build compact project tree & dependency edges so AI never wastes turns exploring layout
    const projectTreeText = renderCompactTree(manifest.tree, 250);
    const edgesText =
      isProjectWide || parsedQuery.intent === 'MODIFICATION' || parsedQuery.intent === 'DEPENDENCIES' || parsedQuery.intent === 'DEPENDENTS'
        ? manifest.edges
            .slice(0, 200)
            .map(([from, to]) => `${from} → ${to}`)
            .join('\n')
        : '';

    const headerOverheadTokens = Math.ceil(
      (projectTreeText.length + edgesText.length + 320) / 4
    );
    const usableBudget = Math.max(400, maxTokens - Math.min(headerOverheadTokens, Math.floor(maxTokens * 0.45)));

    // For PROJECT_WIDE refactors prioritize full architecture map coverage before source snippets
    const mapBudget = includeSnippets
      ? Math.floor(usableBudget * (isProjectWide ? 0.78 : 0.55))
      : usableBudget;
    const compressor = new ContextCompressor(
      callFilter,
      this.config.analysis.maxEffectsPerSymbol
    );
    const compressed = compressor.compress(ranked, mapBudget, parsedQuery.intent);

    // Optional Blast Radius section (for targeted nodes) or coupling summary (for PROJECT_WIDE)
    let impactSection = '';
    if (includeBlastRadius) {
      if (isProjectWide) {
        const audit = ArchitectureAuditor.auditArchitecture(this.index, this.graph);
        const topHotspots = audit.hotspots
          .slice(0, 6)
          .map((h) => `${h.filePath} (in:${h.fanIn}, out:${h.fanOut})`)
          .join(', ');
        const lines: string[] = [];
        if (topHotspots) lines.push(`Top Coupling Hotspots: ${topHotspots}`);
        if (audit.cycles.length > 0) {
          lines.push(`Import Cycles (${audit.cycles.length}): ${audit.cycles.map((c) => c.join(' → ')).join(' | ')}`);
        }
        if (audit.unusedImports.length > 0) {
          lines.push(
            `Unused Imports (${audit.unusedImports.length}): ${audit.unusedImports
              .slice(0, 10)
              .map((u) => `${u.filePath} (${u.source})`)
              .join(', ')}`
          );
        }
        impactSection = lines.join('\n');
      } else {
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
    }

    // Collect source code snippets within remaining token budget
    const snippets: SourceSnippet[] = [];
    let usedTokens =
      headerOverheadTokens +
      compressed.tokenCount +
      Math.ceil((impactSection.length + 120) / 4);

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

      const maxFileSnippets = isProjectWide ? 20 : 4;
      let fileSnippetCount = 0;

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
        } else if (ctx.type === 'file' && ctx.filePath && fileSnippetCount < maxFileSnippets) {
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
          fileSnippetCount++;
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

    const coverageText =
      `Files mapped: ${includedFiles.length}/${totalIndexedFiles} | Intent: ${parsedQuery.intent}` +
      (includedFiles.length < totalIndexedFiles
        ? ' (partial slice — see project_tree for full layout)'
        : ' (complete workspace map)');
    const agentHint = isProjectWide
      ? 'Full indexed file tree, architecture map, and import edges (including UnusedDeps) are provided below. Plan all moves/edits directly from this map before scanning disk; only open files you need to edit.'
      : 'Use the project_tree and architecture_map to stay context-aware. Refer to the manifest file if broader repo context is needed before scanning unrelated files.';

    const renderData = {
      task: req.query ?? effectiveQueryText,
      coverageText,
      manifestPath: req.manifestPath,
      agentHint,
      projectTreeText,
      edgesText,
      compressedMap: compressed.text,
      impactSection,
      snippets,
    };

    const content =
      format === 'xml'
        ? this.renderXml(renderData)
        : this.renderMarkdown(renderData);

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
      totalIndexedFiles,
      intent: parsedQuery.intent,
      isProjectWide,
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

  private renderMarkdown(data: {
    task: string;
    coverageText: string;
    manifestPath?: string;
    agentHint: string;
    projectTreeText: string;
    edgesText: string;
    compressedMap: string;
    impactSection: string;
    snippets: SourceSnippet[];
  }): string {
    const sections: string[] = [
      `# Orchid Context Pack`,
      `**Focus:** ${data.task}`,
      `**Coverage:** ${data.coverageText}`,
    ];
    if (data.manifestPath) {
      sections.push(`**Manifest JSON:** \`${data.manifestPath}\``);
    }
    sections.push(`> ${data.agentHint}`);
    if (data.projectTreeText) {
      sections.push('', '## Project Tree', data.projectTreeText);
    }
    sections.push('', data.compressedMap);
    if (data.edgesText) {
      sections.push('', '## Dependency Edges', data.edgesText);
    }
    if (data.impactSection) {
      sections.push('', '## Architecture & Blast Radius', data.impactSection);
    }
    if (data.snippets.length > 0) {
      sections.push('', '## Key Source Snippets');
      for (const s of data.snippets) {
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

  private renderXml(data: {
    task: string;
    coverageText: string;
    manifestPath?: string;
    agentHint: string;
    projectTreeText: string;
    edgesText: string;
    compressedMap: string;
    impactSection: string;
    snippets: SourceSnippet[];
  }): string {
    const esc = (s: string): string =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    const lines: string[] = [
      `<orchid_context>`,
      `  <focus>${esc(data.task)}</focus>`,
      `  <coverage>${esc(data.coverageText)}</coverage>`,
    ];
    if (data.manifestPath) {
      lines.push(`  <manifest_ref>${esc(data.manifestPath)}</manifest_ref>`);
    }
    lines.push(`  <agent_hint>${esc(data.agentHint)}</agent_hint>`);
    if (data.projectTreeText) {
      lines.push(`  <project_tree>`, data.projectTreeText, `  </project_tree>`);
    }
    lines.push(`  <architecture_map>`, data.compressedMap, `  </architecture_map>`);
    if (data.edgesText) {
      lines.push(`  <dependency_edges>`, data.edgesText, `  </dependency_edges>`);
    }
    if (data.impactSection) {
      lines.push(`  <blast_radius>`, data.impactSection, `  </blast_radius>`);
    }
    if (data.snippets.length > 0) {
      lines.push(`  <source_snippets>`);
      for (const s of data.snippets) {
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

// ============================================================================
// Orchid — Local MCP (Model Context Protocol) Server
// ============================================================================
// JSON-RPC 2.0 handler exposing Orchid's codebase index, smart context
// packager, impact radius, path tracing, and architecture health audit.
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { OrchidConfig, DEFAULT_ORCHID_CONFIG } from '../../core/config/orchidConfig';
import { ProjectIndex } from '../../core/knowledge/projectIndex';
import {
  buildProjectManifest,
  serializeManifestCompact,
} from '../../core/knowledge/manifestBuilder';
import { DependencyGraph } from '../../core/graph/dependencyGraph';
import { ArchitectureAuditor } from '../../core/graph/architectureAuditor';
import { ContextPackager, ContextPackFormat } from '../../core/packager/contextPackager';
import { SymbolResolver } from '../../core/retrieval/symbolResolver';
import { loadWorkspaceFromDisk } from './workspaceLoader';

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export class OrchidMcpServer {
  private index: ProjectIndex;
  private graph: DependencyGraph;
  private lastIndexedAt = 0;

  constructor(
    private readonly workspaceRoot: string,
    private readonly config: OrchidConfig = DEFAULT_ORCHID_CONFIG,
    initialData?: { index: ProjectIndex; graph: DependencyGraph }
  ) {
    if (initialData) {
      this.index = initialData.index;
      this.graph = initialData.graph;
      this.lastIndexedAt = Date.now();
    } else {
      this.index = new ProjectIndex();
      this.graph = new DependencyGraph();
    }
  }

  private ensureIndexed(forceRefresh = false): void {
    const staleMs = 15000;
    if (
      forceRefresh ||
      this.index.totalFiles === 0 ||
      Date.now() - this.lastIndexedAt > staleMs
    ) {
      const loaded = loadWorkspaceFromDisk(this.workspaceRoot, this.config);
      this.index = loaded.index;
      this.graph = loaded.graph;
      this.lastIndexedAt = Date.now();
    }
  }

  private readWorkspaceFile(relPath: string): string | undefined {
    const full = path.resolve(this.workspaceRoot, relPath);
    const rel = path.relative(this.workspaceRoot, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return undefined;
    }
    try {
      return fs.readFileSync(full, 'utf-8');
    } catch {
      return undefined;
    }
  }

  async handleRequest(req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
    const id = req.id ?? null;

    if (req.method === 'notifications/initialized') {
      return null;
    }

    if (req.method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (req.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: {
            name: 'orchid-mcp',
            version: '0.2.0',
          },
        },
      };
    }

    if (req.method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: this.getToolDefinitions() },
      };
    }

    if (req.method === 'tools/call') {
      const params = req.params ?? {};
      const toolName = String(params.name ?? '');
      const args = (params.arguments ?? {}) as Record<string, unknown>;

      try {
        const text = this.executeTool(toolName, args);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: err instanceof Error ? err.message : String(err),
              },
            ],
          },
        };
      }
    }

    if (req.id === undefined) {
      return null;
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  private executeTool(name: string, args: Record<string, unknown>): string {
    const refresh = Boolean(args.refresh);
    this.ensureIndexed(refresh);

    switch (name) {
      case 'orchid_get_manifest': {
        const wsName = path.basename(this.workspaceRoot);
        const manifest = buildProjectManifest(wsName, this.index, this.graph);
        return serializeManifestCompact(manifest);
      }

      case 'orchid_search_symbols': {
        const query = String(args.query ?? '');
        const limit = typeof args.limit === 'number' ? Math.max(1, args.limit) : 25;
        const matches = this.index.searchSymbols(query).slice(0, limit);
        return JSON.stringify(
          matches.map((m) => ({
            name: m.symbolInfo.name,
            kind: m.symbolInfo.kind,
            parent: m.symbolInfo.parentSymbol,
            filePath: m.filePath,
            lines: `${m.symbolInfo.startLine}-${m.symbolInfo.endLine}`,
            summary: m.symbolInfo.summary,
          })),
          null,
          2
        );
      }

      case 'orchid_get_context_pack': {
        const packager = new ContextPackager(this.index, this.graph, this.config);
        const result = packager.package({
          query: typeof args.query === 'string' ? args.query : undefined,
          targetFiles: Array.isArray(args.targetFiles)
            ? (args.targetFiles as string[])
            : undefined,
          targetSymbols: Array.isArray(args.targetSymbols)
            ? (args.targetSymbols as string[])
            : undefined,
          maxTokens: typeof args.maxTokens === 'number' ? args.maxTokens : 6000,
          format: args.format === 'xml' ? 'xml' : ('markdown' as ContextPackFormat),
          includeSnippets: args.includeSnippets !== false,
          readSource: (fp) => this.readWorkspaceFile(fp),
        });
        return (
          `${result.content}\n\n` +
          `<!-- Orchid Stats: ${result.tokenCount} tokens (${result.reductionPct}% reduction vs ${result.rawFilesTokenCount} raw file tokens), ${result.snippetCount} snippet(s) -->`
        );
      }

      case 'orchid_get_impact_radius': {
        const target = String(args.target ?? '');
        const maxDepth = typeof args.maxDepth === 'number' ? args.maxDepth : 4;
        const nodeId = this.resolveTargetToNodeId(target);
        if (!nodeId) {
          return JSON.stringify({ error: `Target not found in index: ${target}` });
        }
        const report = ArchitectureAuditor.analyzeImpact(
          nodeId,
          this.index,
          this.graph,
          maxDepth
        );
        return JSON.stringify(report, null, 2);
      }

      case 'orchid_audit_architecture': {
        const audit = ArchitectureAuditor.auditArchitecture(this.index, this.graph);
        return JSON.stringify(audit, null, 2);
      }

      case 'orchid_trace_path': {
        const source = String(args.source ?? '');
        const target = String(args.target ?? '');
        const maxDepth = typeof args.maxDepth === 'number' ? args.maxDepth : 6;
        const srcId = this.resolveTargetToNodeId(source);
        const tgtId = this.resolveTargetToNodeId(target);
        if (!srcId || !tgtId) {
          return JSON.stringify({
            error: `Could not resolve ${!srcId ? source : target} in graph.`,
          });
        }
        let pathIds = this.graph.findPath(srcId, tgtId, maxDepth);
        if (!pathIds) {
          const srcNode = this.graph.getNode(srcId);
          const tgtNode = this.graph.getNode(tgtId);
          if (srcNode?.filePath && tgtNode?.filePath) {
            pathIds = this.graph.findPath(
              `file:${srcNode.filePath}`,
              `file:${tgtNode.filePath}`,
              maxDepth
            );
          }
        }
        return JSON.stringify({ source: srcId, target: tgtId, path: pathIds }, null, 2);
      }

      default:
        throw new Error(`Unknown Orchid MCP tool: ${name}`);
    }
  }

  private resolveTargetToNodeId(target: string): string | undefined {
    if (this.graph.hasNode(target)) return target;
    if (this.graph.hasNode(`file:${target}`)) return `file:${target}`;

    const matchingFile = this.index
      .getAllFilePaths()
      .find((fp) => fp === target || fp.endsWith(target));
    if (matchingFile && this.graph.hasNode(`file:${matchingFile}`)) {
      return `file:${matchingFile}`;
    }

    const resolver = new SymbolResolver(this.index);
    const resolved = resolver.resolve([target], true);
    return resolved[0]?.graphNodeId;
  }

  private getToolDefinitions() {
    return [
      {
        name: 'orchid_get_manifest',
        description:
          'Fetch the compact JSON project manifest (all indexed files, types, exports, active/unused local imports, and dependency edges) in one call.',
        inputSchema: {
          type: 'object',
          properties: {
            refresh: { type: 'boolean', description: 'Force re-scan of workspace files' },
          },
        },
      },
      {
        name: 'orchid_search_symbols',
        description:
          'Search classes, functions, methods, interfaces, and components in the workspace AST index.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Symbol name substring' },
            limit: { type: 'number', description: 'Max results (default 25)' },
            refresh: { type: 'boolean', description: 'Force re-scan of workspace files' },
          },
          required: ['query'],
        },
      },
      {
        name: 'orchid_get_context_pack',
        description:
          'Build a token-budgeted architectural context pack (call graph, blast radius, and code snippets) for a query, file, or symbol.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Task description or question' },
            targetFiles: { type: 'array', items: { type: 'string' } },
            targetSymbols: { type: 'array', items: { type: 'string' } },
            maxTokens: { type: 'number', description: 'Token budget (default 6000)' },
            format: { type: 'string', enum: ['markdown', 'xml'] },
            includeSnippets: { type: 'boolean' },
          },
        },
      },
      {
        name: 'orchid_get_impact_radius',
        description:
          'Analyze blast radius (direct & transitive dependents, affected entry points and tests) before modifying a file or symbol.',
        inputSchema: {
          type: 'object',
          properties: {
            target: { type: 'string', description: 'File path or symbol name' },
            maxDepth: { type: 'number', description: 'Traversal depth (default 4)' },
          },
          required: ['target'],
        },
      },
      {
        name: 'orchid_audit_architecture',
        description:
          'Detect circular imports, unused imports, unreferenced exports, and coupling hotspots across the workspace.',
        inputSchema: {
          type: 'object',
          properties: {
            refresh: { type: 'boolean' },
          },
        },
      },
      {
        name: 'orchid_trace_path',
        description:
          'Find the shortest directed dependency/call path between two files or symbols.',
        inputSchema: {
          type: 'object',
          properties: {
            source: { type: 'string' },
            target: { type: 'string' },
            maxDepth: { type: 'number' },
          },
          required: ['source', 'target'],
        },
      },
    ];
  }
}

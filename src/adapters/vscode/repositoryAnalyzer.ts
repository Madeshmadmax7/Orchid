// ============================================================================
// Orchid — Repository Analyzer
// ============================================================================
// Orchestrates full and incremental project analysis with concurrency safety,
// dynamic .gitignore/.orchidignore discovery, and tsconfig path-alias support.
// ============================================================================

import * as vscode from 'vscode';
import * as path from 'path';
import {
  FileMetadata,
  AnalysisResult,
  AnalysisError,
  SCHEMA_VERSION,
} from '../../core/types';
import { analyzeFile } from '../../core/analyzer/fileAnalyzer';
import {
  PathAliasConfig,
  parseTsConfigAliases,
} from '../../core/analyzer/pathAliasResolver';
import { ProjectIndex } from '../../core/knowledge/projectIndex';
import { buildProjectManifest } from '../../core/knowledge/manifestBuilder';
import { DependencyGraph } from '../../core/graph/dependencyGraph';
import { buildGraph } from '../../core/graph/graphBuilder';
import {
  buildExcludeGlob,
  buildIncludeGlob,
  mergeIgnoreRules,
  parseIgnoreFile,
  DynamicIgnoreRules,
  shouldIgnore,
} from '../../core/utils/ignorePatterns';
import { detectLanguage, isSupportedFile } from '../../core/utils/languageDetector';
import { normalizePath, computeHash } from '../../core/utils/fileUtils';
import { MetadataStore } from './metadataStore';
import { ConfigService } from './configService';
import { SemanticIndexer } from './semanticIndexer';

export class RepositoryAnalyzer {
  private activeQueue: Promise<unknown> = Promise.resolve();
  private lastAliasConfig?: PathAliasConfig;

  constructor(
    private metadataStore: MetadataStore,
    private projectIndex: ProjectIndex,
    private graph: DependencyGraph,
    private configService: ConfigService,
    private semanticIndexer?: SemanticIndexer
  ) {}

  private runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const next = this.activeQueue.then(task, task);
    this.activeQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private async loadDynamicIgnoreRules(
    workspaceFolder: vscode.WorkspaceFolder
  ): Promise<DynamicIgnoreRules> {
    const cfg = this.configService.getConfig().analysis;
    let combinedExtra: DynamicIgnoreRules = {
      directories: [],
      filePatterns: [],
      pathGlobs: [],
    };

    const ignoreFiles = cfg.respectGitignore
      ? ['.gitignore', '.orchidignore']
      : ['.orchidignore'];

    for (const fileName of ignoreFiles) {
      try {
        const uri = vscode.Uri.joinPath(workspaceFolder.uri, fileName);
        const data = await vscode.workspace.fs.readFile(uri);
        const parsed = parseIgnoreFile(Buffer.from(data).toString('utf-8'));
        combinedExtra = {
          directories: [...combinedExtra.directories, ...parsed.directories],
          filePatterns: [...combinedExtra.filePatterns, ...parsed.filePatterns],
          pathGlobs: [...combinedExtra.pathGlobs, ...parsed.pathGlobs],
        };
      } catch {
        // Ignore missing ignore file
      }
    }

    return mergeIgnoreRules(cfg, combinedExtra);
  }

  private async loadAliasConfig(
    workspaceFolder: vscode.WorkspaceFolder
  ): Promise<PathAliasConfig | undefined> {
    for (const cfgFile of ['tsconfig.json', 'jsconfig.json']) {
      try {
        const uri = vscode.Uri.joinPath(workspaceFolder.uri, cfgFile);
        const data = await vscode.workspace.fs.readFile(uri);
        const config = parseTsConfigAliases(
          Buffer.from(data).toString('utf-8'),
          ''
        );
        this.lastAliasConfig = config;
        return config;
      } catch {
        // Try next config file
      }
    }
    this.lastAliasConfig = undefined;
    return undefined;
  }

  async analyzeProject(
    workspaceFolder: vscode.WorkspaceFolder,
    token: vscode.CancellationToken
  ): Promise<AnalysisResult> {
    return this.runSerialized(async () => {
      const startTime = Date.now();
      const errors: AnalysisError[] = [];
      const cfg = this.configService.getConfig().analysis;

      await this.metadataStore.initialize();

      const ignoreRules = await this.loadDynamicIgnoreRules(workspaceFolder);
      const aliasConfig = await this.loadAliasConfig(workspaceFolder);

      const includeGlob = buildIncludeGlob();
      const excludeGlob = buildExcludeGlob(ignoreRules);

      const fileUris = await vscode.workspace.findFiles(
        new vscode.RelativePattern(workspaceFolder, includeGlob),
        new vscode.RelativePattern(workspaceFolder, excludeGlob)
      );

      if (token.isCancellationRequested) {
        return this.createCancelledResult(startTime);
      }

      const supportedFiles = fileUris.filter((uri) => {
        if (!isSupportedFile(uri.fsPath)) return false;
        const rel = normalizePath(path.relative(workspaceFolder.uri.fsPath, uri.fsPath));
        return !shouldIgnore(rel, ignoreRules);
      });

      const allMetadata: FileMetadata[] = [];
      const batchSize = Math.max(1, cfg.batchSize);

      for (let i = 0; i < supportedFiles.length; i += batchSize) {
        if (token.isCancellationRequested) {
          return this.createCancelledResult(startTime);
        }

        const batch = supportedFiles.slice(i, i + batchSize);
        const batchResults = await Promise.all(
          batch.map(async (uri) => {
            try {
              return await this.analyzeFileUri(
                uri,
                workspaceFolder,
                aliasConfig,
                cfg.customComponentRules
              );
            } catch (err) {
              const relativePath = normalizePath(
                path.relative(workspaceFolder.uri.fsPath, uri.fsPath)
              );
              errors.push({
                filePath: relativePath,
                error: err instanceof Error ? err.message : String(err),
                phase: 'analyze',
              });
              return null;
            }
          })
        );

        for (const metadata of batchResults) {
          if (metadata) {
            allMetadata.push(metadata);
          }
        }

        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      if (token.isCancellationRequested) {
        return this.createCancelledResult(startTime);
      }

      this.graph.clear();
      const newGraph = buildGraph(allMetadata, aliasConfig);
      for (const node of newGraph.getAllNodes()) {
        this.graph.addNode(node);
      }
      for (const edge of newGraph.getAllEdges()) {
        this.graph.addEdge(edge.source, edge.target, edge.type, edge.metadata);
      }

      this.projectIndex.build(allMetadata);
      await this.persistAll(allMetadata, workspaceFolder);

      if (this.semanticIndexer) {
        this.semanticIndexer.queueFiles(allMetadata, workspaceFolder.uri);
      }

      return {
        projectMetadata: this.projectIndex.toProjectMetadata(
          workspaceFolder.name,
          workspaceFolder.uri.fsPath,
          this.graph.edgeCount
        ),
        fileCount: allMetadata.length,
        symbolCount: this.projectIndex.totalSymbols,
        dependencyCount: this.graph.edgeCount,
        durationMs: Date.now() - startTime,
        errors,
      };
    });
  }

  private async analyzeFileUri(
    uri: vscode.Uri,
    workspaceFolder: vscode.WorkspaceFolder,
    aliasConfig: PathAliasConfig | undefined,
    customComponentRules: ReturnType<ConfigService['getConfig']>['analysis']['customComponentRules']
  ): Promise<FileMetadata> {
    const contentBytes = await vscode.workspace.fs.readFile(uri);
    const content = Buffer.from(contentBytes).toString('utf-8');
    const relativePath = normalizePath(
      path.relative(workspaceFolder.uri.fsPath, uri.fsPath)
    );
    const language = detectLanguage(uri.fsPath);

    const metadata = analyzeFile(relativePath, content, language, {
      aliasConfig,
      customComponentRules,
    });

    const oldMetadata = await this.metadataStore.loadFileMetadata(relativePath);
    if (oldMetadata) {
      if (!metadata.summary && oldMetadata.summary && metadata.hash === oldMetadata.hash) {
        metadata.summary = oldMetadata.summary;
      }
      const oldSymbolMap = new Map(oldMetadata.symbols.map((s) => [s.id, s]));
      for (const newSymbol of metadata.symbols) {
        const oldSymbol = oldSymbolMap.get(newSymbol.id);
        if (
          !newSymbol.summary &&
          oldSymbol?.summary &&
          newSymbol.hash === oldSymbol.hash
        ) {
          newSymbol.summary = oldSymbol.summary;
        }
      }
    }

    return metadata;
  }

  async incrementalReindex(
    workspaceFolder: vscode.WorkspaceFolder,
    token: vscode.CancellationToken
  ): Promise<{ updated: number; unchanged: number; removed: number }> {
    return this.runSerialized(async () => {
      const cfg = this.configService.getConfig().analysis;
      const ignoreRules = await this.loadDynamicIgnoreRules(workspaceFolder);
      const aliasConfig = await this.loadAliasConfig(workspaceFolder);

      const includeGlob = buildIncludeGlob();
      const excludeGlob = buildExcludeGlob(ignoreRules);

      const fileUris = await vscode.workspace.findFiles(
        new vscode.RelativePattern(workspaceFolder, includeGlob),
        new vscode.RelativePattern(workspaceFolder, excludeGlob)
      );

      const supportedFiles = fileUris.filter((uri) => {
        if (!isSupportedFile(uri.fsPath)) return false;
        const rel = normalizePath(path.relative(workspaceFolder.uri.fsPath, uri.fsPath));
        return !shouldIgnore(rel, ignoreRules);
      });

      let updated = 0;
      let unchanged = 0;
      let removed = 0;

      const currentPaths = new Set<string>();
      const updatedFiles: FileMetadata[] = [];

      for (const uri of supportedFiles) {
        if (token.isCancellationRequested) break;

        const contentBytes = await vscode.workspace.fs.readFile(uri);
        const content = Buffer.from(contentBytes).toString('utf-8');
        const relativePath = normalizePath(
          path.relative(workspaceFolder.uri.fsPath, uri.fsPath)
        );
        currentPaths.add(relativePath);

        const currentHash = computeHash(content);
        const isStale = await this.metadataStore.isStale(relativePath, currentHash);

        if (isStale) {
          const language = detectLanguage(uri.fsPath);
          const metadata = analyzeFile(relativePath, content, language, {
            aliasConfig,
            customComponentRules: cfg.customComponentRules,
          });

          const oldMetadata = await this.metadataStore.loadFileMetadata(relativePath);
          if (oldMetadata) {
            const oldSymbolMap = new Map(oldMetadata.symbols.map((s) => [s.id, s]));
            for (const newSymbol of metadata.symbols) {
              const oldSymbol = oldSymbolMap.get(newSymbol.id);
              if (
                !newSymbol.summary &&
                oldSymbol?.summary &&
                newSymbol.hash === oldSymbol.hash
              ) {
                newSymbol.summary = oldSymbol.summary;
              }
            }
          }

          this.projectIndex.addFile(metadata);
          await this.metadataStore.saveFileMetadata(metadata);
          updatedFiles.push(metadata);
          updated++;
        } else {
          unchanged++;
        }
      }

      for (const indexedPath of this.projectIndex.getAllFilePaths()) {
        if (!currentPaths.has(indexedPath)) {
          this.projectIndex.removeFile(indexedPath);
          await this.metadataStore.removeFileMetadata(indexedPath);
          removed++;
        }
      }

      if (updated > 0 || removed > 0) {
        this.graph.clear();
        const allFiles = this.projectIndex.getAllFiles();
        const newGraph = buildGraph(allFiles, aliasConfig ?? this.lastAliasConfig);
        for (const node of newGraph.getAllNodes()) {
          this.graph.addNode(node);
        }
        for (const edge of newGraph.getAllEdges()) {
          this.graph.addEdge(edge.source, edge.target, edge.type, edge.metadata);
        }

        const projectMeta = this.projectIndex.toProjectMetadata(
          workspaceFolder.name,
          workspaceFolder.uri.fsPath,
          this.graph.edgeCount
        );
        projectMeta.lastIncrementalUpdate = Date.now();
        await this.metadataStore.saveProjectMetadata(projectMeta);
        await this.metadataStore.saveGraph(this.graph.serialize());
        const manifest = buildProjectManifest(
          workspaceFolder.name,
          this.projectIndex,
          this.graph
        );
        await this.metadataStore.saveManifest(
          manifest,
          this.configService.getConfig().storage.writeManifestToWorkspace,
          workspaceFolder.uri
        );

        if (this.semanticIndexer && updatedFiles.length > 0) {
          this.semanticIndexer.queueFiles(updatedFiles, workspaceFolder.uri);
        }
      }

      return { updated, unchanged, removed };
    });
  }

  private async persistAll(
    files: FileMetadata[],
    workspaceFolder: vscode.WorkspaceFolder
  ): Promise<void> {
    for (const file of files) {
      await this.metadataStore.saveFileMetadata(file);
    }

    const projectMeta = this.projectIndex.toProjectMetadata(
      workspaceFolder.name,
      workspaceFolder.uri.fsPath,
      this.graph.edgeCount
    );
    await this.metadataStore.saveProjectMetadata(projectMeta);
    await this.metadataStore.saveGraph(this.graph.serialize());
    const manifest = buildProjectManifest(
      workspaceFolder.name,
      this.projectIndex,
      this.graph
    );
    await this.metadataStore.saveManifest(
      manifest,
      this.configService.getConfig().storage.writeManifestToWorkspace,
      workspaceFolder.uri
    );
  }

  async loadExistingData(): Promise<boolean> {
    const projectMeta = await this.metadataStore.loadProjectMetadata();
    if (!projectMeta) return false;

    const files = await this.metadataStore.loadAllFileMetadata();
    if (files.length === 0) return false;

    this.projectIndex.build(files);

    const graphData = await this.metadataStore.loadGraph();
    if (graphData) {
      this.graph.clear();
      const loaded = DependencyGraph.deserialize(graphData);
      for (const node of loaded.getAllNodes()) {
        this.graph.addNode(node);
      }
      for (const edge of loaded.getAllEdges()) {
        this.graph.addEdge(edge.source, edge.target, edge.type, edge.metadata);
      }
    }

    return true;
  }

  private createCancelledResult(startTime: number): AnalysisResult {
    return {
      projectMetadata: {
        projectName: '',
        rootPath: '',
        languages: {},
        totalFiles: 0,
        totalSymbols: 0,
        totalDependencies: 0,
        lastFullAnalysis: 0,
        lastIncrementalUpdate: 0,
        componentTypes: {},
        version: SCHEMA_VERSION,
      },
      fileCount: 0,
      symbolCount: 0,
      dependencyCount: 0,
      durationMs: Date.now() - startTime,
      errors: [
        {
          filePath: '',
          error: 'Analysis cancelled by user',
          phase: 'analyze',
        },
      ],
    };
  }
}

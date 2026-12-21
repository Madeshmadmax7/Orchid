// ============================================================================
// Orchid — Commands Registration
// ============================================================================

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { RepositoryAnalyzer } from './repositoryAnalyzer';
import { MetadataStore } from './metadataStore';
import { ProjectIndex } from '../../core/knowledge/projectIndex';
import { DependencyGraph } from '../../core/graph/dependencyGraph';
import { ContextPackager, ContextPackFormat } from '../../core/packager/contextPackager';
import { buildProjectManifest } from '../../core/knowledge/manifestBuilder';
import { normalizePath } from '../../core/utils/fileUtils';
import { SidebarProvider } from './sidebarProvider';
import { ComponentTreeProvider } from './componentTreeProvider';
import { SemanticIndexer } from './semanticIndexer';
import { GraphWebviewProvider } from './graphWebviewProvider';
import { ConfigService } from './configService';
import { ByokClient } from './byokClient';
import { LicenseManager } from './licenseManager';
import { getLastTokenReport } from './chatParticipant';

export function registerCommands(
  context: vscode.ExtensionContext,
  analyzer: RepositoryAnalyzer,
  metadataStore: MetadataStore,
  projectIndex: ProjectIndex,
  graph: DependencyGraph,
  sidebarProvider: SidebarProvider,
  componentTreeProvider: ComponentTreeProvider,
  semanticIndexer: SemanticIndexer,
  graphWebviewProvider: GraphWebviewProvider,
  configService: ConfigService,
  byokClient: ByokClient,
  licenseManager: LicenseManager
): void {
  const ensureProAccess = async (featureName: string): Promise<boolean> => {
    const status = licenseManager.getStatus();
    if (status.isProActive) {
      return true;
    }
    const pick = await vscode.window.showInformationMessage(
      `Orchid Pro is required for ${featureName} (your 14-day Pro trial has ended).`,
      'Activate License'
    );
    if (pick === 'Activate License') {
      await vscode.commands.executeCommand('orchid.activateLicense');
      return licenseManager.getStatus().isProActive;
    }
    return false;
  };

  // ── Analyze Project ─────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.analyzeProject', async () => {
      const workspaceFolder = await pickWorkspaceFolder();
      if (!workspaceFolder) return;

      sidebarProvider.setIndexing(true);
      try {
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Orchid',
            cancellable: true,
          },
          async (progress, token) => {
            progress.report({ message: 'Analyzing workspace architecture...' });
            const res = await analyzer.analyzeProject(workspaceFolder, token);
            if (token.isCancellationRequested) {
              vscode.window.showWarningMessage('Orchid: Analysis cancelled.');
              return null;
            }
            progress.report({
              message: `Indexed ${res.fileCount} files`,
              increment: 100,
            });
            return res;
          }
        );

        if (result) {
          sidebarProvider.setProjectMetadata(result.projectMetadata);
          sidebarProvider.setAnalysisResult({
            fileCount: result.fileCount,
            symbolCount: result.symbolCount,
            dependencyCount: result.dependencyCount,
            durationMs: result.durationMs,
            errors: result.errors.length,
          });
          componentTreeProvider.setProjectIndex(
            projectIndex,
            workspaceFolder.uri.fsPath
          );
          graphWebviewProvider.refresh();

          const errorMsg =
            result.errors.length > 0 ? ` (${result.errors.length} errors)` : '';
          vscode.window.showInformationMessage(
            `Orchid: Indexed ${result.fileCount} files, ${result.symbolCount} symbols, ` +
              `${result.dependencyCount} edges in ${(result.durationMs / 1000).toFixed(1)}s${errorMsg}`
          );
        }
      } catch (err) {
        vscode.window.showErrorMessage(
          `Orchid: Analysis failed — ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        sidebarProvider.setIndexing(false);
      }
    })
  );

  // ── Reindex Changed Files ───────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.reindexChanged', async () => {
      const workspaceFolder = await pickWorkspaceFolder();
      if (!workspaceFolder) return;

      if (!(await metadataStore.hasData())) {
        vscode.window.showWarningMessage(
          'Orchid: No existing index found. Run "Orchid: Analyze Project" first.'
        );
        return;
      }

      sidebarProvider.setIndexing(true);
      try {
        const result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Orchid: Reindexing...',
            cancellable: true,
          },
          async (_progress, token) =>
            analyzer.incrementalReindex(workspaceFolder, token)
        );

        const projectMeta = await metadataStore.loadProjectMetadata();
        if (projectMeta) {
          sidebarProvider.setProjectMetadata(projectMeta);
        }
        componentTreeProvider.setProjectIndex(
          projectIndex,
          workspaceFolder.uri.fsPath
        );
        graphWebviewProvider.refresh();

        vscode.window.showInformationMessage(
          `Orchid: Reindexed — ${result.updated} updated, ${result.unchanged} unchanged, ${result.removed} removed`
        );
      } catch (err) {
        vscode.window.showErrorMessage(
          `Orchid: Reindex failed — ${err instanceof Error ? err.message : String(err)}`
        );
      } finally {
        sidebarProvider.setIndexing(false);
      }
    })
  );

  // ── Open Interactive Architecture Studio ────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.openStudio', async () => {
      if (!(await ensureProAccess('Architecture Studio'))) return;
      const folder = await pickWorkspaceFolder();
      if (!folder) return;
      graphWebviewProvider.show(folder.uri.fsPath, 'graph');
    })
  );

  const ensureIndexedForPrompt = async (folder: vscode.WorkspaceFolder): Promise<boolean> => {
    if (projectIndex.totalFiles > 0) return true;
    sidebarProvider.setIndexing(true);
    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Orchid: Indexing workspace for prompt context...',
          cancellable: true,
        },
        async (_progress, token) => analyzer.analyzeProject(folder, token)
      );
      sidebarProvider.setProjectMetadata(result.projectMetadata);
      componentTreeProvider.setProjectIndex(projectIndex, folder.uri.fsPath);
      graphWebviewProvider.refresh();
      return projectIndex.totalFiles > 0;
    } catch (err) {
      vscode.window.showErrorMessage(
        `Orchid: Auto-index failed — ${err instanceof Error ? err.message : String(err)}`
      );
      return false;
    } finally {
      sidebarProvider.setIndexing(false);
    }
  };

  // ── Export Compact Workspace Manifest (.orchid/manifest.json) ───────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.exportManifest', async () => {
      const folder = await pickWorkspaceFolder();
      if (!folder) return;
      if (!(await ensureIndexedForPrompt(folder))) return;

      const manifest = buildProjectManifest(folder.name, projectIndex, graph);
      const manifestUri = await metadataStore.saveManifest(manifest, true, folder.uri);
      const relManifest = normalizePath(path.relative(folder.uri.fsPath, manifestUri.fsPath));
      const starterPrompt =
        `First read \`${relManifest}\` (generated by Orchid: ${manifest.stats.files} files, ${manifest.stats.edges} edges, active & unused local deps) to understand the project structure before scanning files.`;
      await vscode.env.clipboard.writeText(starterPrompt);
      vscode.window.showInformationMessage(
        `Orchid: Exported ${relManifest} (${manifest.stats.files} files) and copied AI starter prompt to clipboard.`
      );
    })
  );

  // ── Copy Smart Context Pack (Task / Prompt) ─────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.copySmartContext', async () => {
      if (!(await ensureProAccess('Smart Multi-File Context Packager'))) return;
      const folder = await pickWorkspaceFolder();
      if (!folder) return;
      if (!(await ensureIndexedForPrompt(folder))) return;

      const query = await vscode.window.showInputBox({
        prompt: 'What task or feature do you want AI context packaged for?',
        placeHolder: 'e.g. Split files into folders or trace checkout to db',
      });
      if (!query) return;

      const budgetPick = await vscode.window.showQuickPick(
        [
          { label: '4,000 tokens (Focused)', value: 4000 },
          { label: '8,000 tokens (Balanced)', value: 8000 },
          { label: '16,000 tokens (Deep)', value: 16000 },
        ],
        { placeHolder: 'Select context token budget' }
      );
      if (!budgetPick) return;

      const formatPick = await vscode.window.showQuickPick(
        [
          { label: 'Markdown (ChatGPT / Copilot / Cursor)', value: 'markdown' as ContextPackFormat },
          { label: 'XML (Claude / Structured Prompts)', value: 'xml' as ContextPackFormat },
        ],
        { placeHolder: 'Select output format' }
      );
      if (!formatPick) return;

      const cfg = configService.getConfig();
      const manifestPath = metadataStore.getManifestPath(
        folder.uri,
        cfg.storage.writeManifestToWorkspace
      );
      const packager = new ContextPackager(projectIndex, graph, cfg);
      const pack = packager.package({
        query,
        maxTokens: budgetPick.value,
        format: formatPick.value,
        includeSnippets: true,
        includeBlastRadius: true,
        manifestPath,
        projectName: folder.name,
        readSource: (rel) => safeReadWorkspaceFile(folder.uri.fsPath, rel),
      });

      await vscode.env.clipboard.writeText(pack.content);
      vscode.window.showInformationMessage(
        `Orchid: Copied ${pack.tokenCount}-token ${pack.format.toUpperCase()} context (${pack.includedFiles.length}/${pack.totalIndexedFiles} files, ${pack.snippetCount} snippet(s)).`
      );
    })
  );

  // ── Copy File Context (Free tier single-file + neighbors) ───────────
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'orchid.copyFileContext',
      async (resource?: vscode.Uri) => {
        const folder = await pickWorkspaceFolder();
        if (!folder) return;
        if (!(await ensureIndexedForPrompt(folder))) return;

        const targetUri =
          resource instanceof vscode.Uri
            ? resource
            : vscode.window.activeTextEditor?.document.uri;

        if (!targetUri) {
          vscode.window.showWarningMessage('Orchid: Open or select a file first.');
          return;
        }

        const relPath = normalizePath(
          path.relative(folder.uri.fsPath, targetUri.fsPath)
        );
        const cfg = configService.getConfig();
        const manifestPath = metadataStore.getManifestPath(
          folder.uri,
          cfg.storage.writeManifestToWorkspace
        );
        const packager = new ContextPackager(projectIndex, graph, cfg);
        const pack = packager.package({
          targetFiles: [relPath],
          maxTokens: 6000,
          format: 'markdown',
          includeSnippets: true,
          includeBlastRadius: true,
          manifestPath,
          projectName: folder.name,
          readSource: (rel) => safeReadWorkspaceFile(folder.uri.fsPath, rel),
        });

        await vscode.env.clipboard.writeText(pack.content);
        vscode.window.showInformationMessage(
          `Orchid: Copied context slice for ${path.posix.basename(relPath)} (~${pack.tokenCount} tokens).`
        );
      }
    )
  );

  // ── Copy Local MCP Config ───────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.copyMcpConfig', async () => {
      if (!(await ensureProAccess('Local MCP Server'))) return;
      const folder = await pickWorkspaceFolder();
      if (!folder) return;

      const mcpScript = path.join(context.extensionPath, 'dist', 'mcp-server.js');
      const snippet = JSON.stringify(
        {
          mcpServers: {
            orchid: {
              command: 'node',
              args: [mcpScript, '--workspace', folder.uri.fsPath],
            },
          },
        },
        null,
        2
      );

      await vscode.env.clipboard.writeText(snippet);
      vscode.window.showInformationMessage(
        'Orchid: MCP server JSON config copied to clipboard. Paste into Claude Code, Cursor, or Antigravity MCP config.'
      );
    })
  );

  // ── BYOK API Key Management ─────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.setByokApiKey', async () => {
      const key = await vscode.window.showInputBox({
        prompt: 'Enter your OpenAI / OpenRouter / Anthropic / Gemini API key (stored in VS Code SecretStorage)',
        password: true,
        ignoreFocusOut: true,
      });
      if (!key) return;
      await byokClient.setApiKey(key);
      vscode.window.showInformationMessage(
        'Orchid: BYOK API key saved securely. Configure "orchid.ai.provider" in Settings if needed.'
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.clearByokApiKey', async () => {
      await byokClient.clearApiKey();
      vscode.window.showInformationMessage('Orchid: BYOK API key removed.');
    })
  );

  // ── Pro License Management ──────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.activateLicense', async () => {
      const status = licenseManager.getStatus();
      const key = await vscode.window.showInputBox({
        prompt:
          status.tier === 'pro'
            ? `Orchid Pro is active (${status.keyPreview}). Enter a new key to replace it:`
            : 'Enter your Orchid Pro license key:',
        placeHolder: 'XXXX-XXXX-XXXX-XXXX',
        ignoreFocusOut: true,
      });
      if (!key) return;

      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Orchid: Validating license...',
        },
        async () =>
          licenseManager.activateLicense(key, configService.getConfig().license)
      );

      if (result.ok) {
        vscode.window.showInformationMessage(result.message);
      } else {
        vscode.window.showErrorMessage(`Orchid: ${result.message}`);
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.deactivateLicense', async () => {
      await licenseManager.deactivateLicense();
      vscode.window.showInformationMessage('Orchid: License removed from this device.');
    })
  );

  // ── Enrich Summaries with AI ────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.enrichWithAI', async () => {
      const workspaceFolder = await pickWorkspaceFolder();
      if (!workspaceFolder) return;

      const files = projectIndex.getAllFiles();
      if (files.length === 0) {
        vscode.window.showWarningMessage(
          'Orchid: Run "Orchid: Analyze Project" before AI enrichment.'
        );
        return;
      }

      semanticIndexer.queueFiles(files, workspaceFolder.uri, true);
      vscode.window.showInformationMessage(
        'Orchid: Queued missing file and symbol summaries for AI enrichment.'
      );
    })
  );

  // ── Clear Cache ─────────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.clearCache', async () => {
      const confirm = await vscode.window.showWarningMessage(
        'Orchid: Clear all indexed project data?',
        { modal: true },
        'Clear'
      );
      if (confirm !== 'Clear') return;

      try {
        semanticIndexer.cancel();
        await metadataStore.clear();
        projectIndex.clear();
        graph.clear();
        sidebarProvider.clearData();
        componentTreeProvider.clearData();
        graphWebviewProvider.refresh();
        vscode.window.showInformationMessage('Orchid: Index cleared.');
      } catch (err) {
        vscode.window.showErrorMessage(
          `Orchid: Failed to clear index — ${err instanceof Error ? err.message : String(err)}`
        );
      }
    })
  );

  // ── Show Overview ───────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.showOverview', () => {
      void vscode.commands.executeCommand('workbench.view.extension.orchid');
    })
  );

  // ── Search Symbols ──────────────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.search', async () => {
      const query = await vscode.window.showInputBox({
        prompt: 'Search Orchid symbols (classes, functions, methods, etc.)',
        placeHolder: 'e.g. PaymentService or verify_token',
      });
      if (!query) return;

      const results = projectIndex.searchSymbols(query);
      if (results.length === 0) {
        vscode.window.showInformationMessage(`Orchid: No symbols matching "${query}".`);
        return;
      }

      const items = results.map((res) => {
        const symbol = res.symbolInfo;
        const icon = getSymbolIconString(symbol.kind);
        const desc = symbol.parameters ? `(${symbol.parameters.length} params)` : '';
        return {
          label: `${icon} ${symbol.name} ${desc}`.trim(),
          description: res.filePath,
          detail: `${symbol.kind} | Line ${symbol.startLine}${symbol.summary ? ` — ${symbol.summary}` : ''}`,
          location: res,
        };
      });

      const selected = await vscode.window.showQuickPick(items, {
        matchOnDescription: true,
        matchOnDetail: true,
        placeHolder: `Found ${results.length} symbol(s). Select to jump.`,
      });

      if (selected) {
        const workspaceFolder = await pickWorkspaceFolder();
        if (workspaceFolder) {
          const absolutePath = path.join(
            workspaceFolder.uri.fsPath,
            selected.location.filePath
          );
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(absolutePath));
          const editor = await vscode.window.showTextDocument(doc);
          const line = Math.max(0, selected.location.symbolInfo.startLine - 1);
          const range = new vscode.Range(line, 0, line, 0);
          editor.selection = new vscode.Selection(line, 0, line, 0);
          editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
        }
      }
    })
  );

  // ── Copy Last Token Report ──────────────────────────────────────────
  context.subscriptions.push(
    vscode.commands.registerCommand('orchid.copyLastTokenReport', async () => {
      const report = getLastTokenReport();
      if (!report) {
        vscode.window.showWarningMessage(
          'Orchid: No context report yet. Ask a question with @orchid first.'
        );
        return;
      }
      await vscode.env.clipboard.writeText(report);
      vscode.window.showInformationMessage('Orchid: Context report copied to clipboard.');
    })
  );
}

function safeReadWorkspaceFile(wsRoot: string, relPath: string): string | undefined {
  const full = path.resolve(wsRoot, relPath);
  const rel = path.relative(wsRoot, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  try {
    return fs.readFileSync(full, 'utf-8');
  } catch {
    return undefined;
  }
}

function getSymbolIconString(kind: string): string {
  const iconMap: Record<string, string> = {
    class: '$(symbol-class)',
    function: '$(symbol-method)',
    method: '$(symbol-method)',
    property: '$(symbol-property)',
    interface: '$(symbol-interface)',
    type: '$(symbol-class)',
    enum: '$(symbol-enum)',
    variable: '$(symbol-variable)',
    constant: '$(symbol-constant)',
    'react-component': '$(symbol-misc)',
  };
  return iconMap[kind] ?? '$(symbol-misc)';
}

async function pickWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    vscode.window.showErrorMessage('Orchid: Open a workspace folder first.');
    return undefined;
  }
  if (folders.length === 1) {
    return folders[0];
  }

  const activeUri = vscode.window.activeTextEditor?.document.uri;
  if (activeUri) {
    const activeFolder = vscode.workspace.getWorkspaceFolder(activeUri);
    if (activeFolder) return activeFolder;
  }

  const picked = await vscode.window.showQuickPick(
    folders.map((f) => ({
      label: f.name,
      description: f.uri.fsPath,
      folder: f,
    })),
    { placeHolder: 'Select workspace folder for Orchid' }
  );
  return picked?.folder;
}

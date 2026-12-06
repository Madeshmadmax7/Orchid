// ============================================================================
// Orchid — Commands Registration
// ============================================================================

import * as vscode from 'vscode';
import * as path from 'path';
import { RepositoryAnalyzer } from './repositoryAnalyzer';
import { MetadataStore } from './metadataStore';
import { ProjectIndex } from '../../core/knowledge/projectIndex';
import { DependencyGraph } from '../../core/graph/dependencyGraph';
import { SidebarProvider } from './sidebarProvider';
import { ComponentTreeProvider } from './componentTreeProvider';
import { SemanticIndexer } from './semanticIndexer';
import { getLastTokenReport } from './chatParticipant';

export function registerCommands(
  context: vscode.ExtensionContext,
  analyzer: RepositoryAnalyzer,
  metadataStore: MetadataStore,
  projectIndex: ProjectIndex,
  graph: DependencyGraph,
  sidebarProvider: SidebarProvider,
  componentTreeProvider: ComponentTreeProvider,
  semanticIndexer: SemanticIndexer
): void {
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

  // Prefer the workspace folder containing the currently active editor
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

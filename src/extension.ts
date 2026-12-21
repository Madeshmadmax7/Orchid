// ============================================================================
// Orchid — VS Code Extension Entry Point
// ============================================================================

import * as vscode from 'vscode';
import { ProjectIndex } from './core/knowledge/projectIndex';
import { DependencyGraph } from './core/graph/dependencyGraph';
import { ConfigService } from './adapters/vscode/configService';
import { MetadataStore } from './adapters/vscode/metadataStore';
import { RepositoryAnalyzer } from './adapters/vscode/repositoryAnalyzer';
import { SidebarProvider } from './adapters/vscode/sidebarProvider';
import { ComponentTreeProvider } from './adapters/vscode/componentTreeProvider';
import { GraphWebviewProvider } from './adapters/vscode/graphWebviewProvider';
import { registerCommands } from './adapters/vscode/commands';
import { ChatParticipant } from './adapters/vscode/chatParticipant';
import { SemanticIndexer } from './adapters/vscode/semanticIndexer';
import { ByokClient } from './adapters/vscode/byokClient';
import { LicenseManager } from './adapters/vscode/licenseManager';

export function activate(context: vscode.ExtensionContext): void {
  const outputChannel = vscode.window.createOutputChannel('Orchid');
  context.subscriptions.push(outputChannel);
  outputChannel.appendLine('Orchid: Activating...');

  const workspaceFolders = vscode.workspace.workspaceFolders;
  const primaryFolder = workspaceFolders?.[0];

  const configService = new ConfigService(context);
  const initialConfig = configService.getConfig();

  const extensionStorage = context.storageUri ?? context.globalStorageUri;
  const metadataStore = new MetadataStore(
    extensionStorage,
    primaryFolder?.uri,
    initialConfig.storage.mode
  );

  context.subscriptions.push(
    configService.onDidChange((updated) => {
      metadataStore.setMode(updated.storage.mode);
    })
  );

  const projectIndex = new ProjectIndex();
  const graph = new DependencyGraph();

  const byokClient = new ByokClient(context.secrets);
  const licenseManager = new LicenseManager(context);

  const sidebarProvider = new SidebarProvider(context.extensionUri);
  sidebarProvider.setLicenseStatus(licenseManager.getStatus());
  context.subscriptions.push(
    licenseManager.onDidChange((status) => sidebarProvider.setLicenseStatus(status))
  );

  const componentTreeProvider = new ComponentTreeProvider();
  const graphWebviewProvider = new GraphWebviewProvider(
    context.extensionUri,
    projectIndex,
    graph,
    configService,
    metadataStore
  );

  const semanticIndexer = new SemanticIndexer(
    metadataStore,
    configService,
    outputChannel,
    sidebarProvider,
    byokClient
  );

  const analyzer = new RepositoryAnalyzer(
    metadataStore,
    projectIndex,
    graph,
    configService,
    semanticIndexer
  );

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      SidebarProvider.viewType,
      sidebarProvider
    )
  );

  const treeView = vscode.window.createTreeView('orchid.components', {
    treeDataProvider: componentTreeProvider,
    showCollapseAll: true,
  });
  context.subscriptions.push(treeView);

  const chatParticipant = new ChatParticipant(
    projectIndex,
    graph,
    configService,
    outputChannel,
    byokClient,
    analyzer,
    metadataStore
  );
  chatParticipant.register(context);

  registerCommands(
    context,
    analyzer,
    metadataStore,
    projectIndex,
    graph,
    sidebarProvider,
    componentTreeProvider,
    semanticIndexer,
    graphWebviewProvider,
    configService,
    byokClient,
    licenseManager
  );

  if (primaryFolder) {
    void loadExistingData(
      analyzer,
      metadataStore,
      projectIndex,
      sidebarProvider,
      componentTreeProvider,
      primaryFolder,
      outputChannel
    );
  }

  // ── Debounced Auto-Reindex on Save (multi-root safe & cancellable) ─────
  let reindexTimeout: NodeJS.Timeout | undefined;
  let activeReindexCts: vscode.CancellationTokenSource | undefined;

  context.subscriptions.push({
    dispose: () => {
      if (reindexTimeout) clearTimeout(reindexTimeout);
      activeReindexCts?.dispose();
    },
  });

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      const cfg = configService.getConfig().analysis;
      if (!cfg.autoReindexOnSave) return;

      const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
      if (!folder) return;

      if (reindexTimeout) clearTimeout(reindexTimeout);
      activeReindexCts?.cancel();
      activeReindexCts?.dispose();

      reindexTimeout = setTimeout(async () => {
        activeReindexCts = new vscode.CancellationTokenSource();
        try {
          const result = await analyzer.incrementalReindex(
            folder,
            activeReindexCts.token
          );
          if (result.updated > 0 || result.removed > 0) {
            const projectMeta = await metadataStore.loadProjectMetadata();
            if (projectMeta) {
              sidebarProvider.setProjectMetadata(projectMeta);
            }
            componentTreeProvider.setProjectIndex(projectIndex, folder.uri.fsPath);
            graphWebviewProvider.refresh();
          }
        } catch (err) {
          outputChannel.appendLine(
            `Orchid: Auto-reindex failed — ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }, Math.max(100, cfg.reindexDebounceMs));
    })
  );

  outputChannel.appendLine('Orchid: Activated.');
}

async function loadExistingData(
  analyzer: RepositoryAnalyzer,
  metadataStore: MetadataStore,
  projectIndex: ProjectIndex,
  sidebarProvider: SidebarProvider,
  componentTreeProvider: ComponentTreeProvider,
  workspaceFolder: vscode.WorkspaceFolder,
  outputChannel: vscode.OutputChannel
): Promise<void> {
  try {
    const loaded = await analyzer.loadExistingData();
    if (loaded) {
      const projectMeta = await metadataStore.loadProjectMetadata();
      if (projectMeta) {
        sidebarProvider.setProjectMetadata(projectMeta);
        componentTreeProvider.setProjectIndex(
          projectIndex,
          workspaceFolder.uri.fsPath
        );
        outputChannel.appendLine(
          `Orchid: Loaded cached index (${projectMeta.totalFiles} files, ${projectMeta.totalSymbols} symbols).`
        );
      }
    }
  } catch (err) {
    outputChannel.appendLine(
      `Orchid: Failed to load cached index — ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

export function deactivate(): void {
  // Handled via context.subscriptions disposables
}

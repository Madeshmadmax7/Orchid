// ============================================================================
// Orchid — Background Semantic Indexer
// ============================================================================
// Optionally enriches AST-extracted symbols with AI summaries grounded in
// actual source snippets. Uses ModelSelector (no hardcoded Copilot vendor lock),
// avoids toast spam, deduplicates queue items, and honors cancellation.
// ============================================================================

import * as vscode from 'vscode';
import * as path from 'path';
import { FileMetadata } from '../../core/types';
import { MetadataStore } from './metadataStore';
import { SidebarProvider } from './sidebarProvider';
import { ConfigService } from './configService';
import { ModelSelector } from './modelSelector';
import { ByokClient } from './byokClient';

export class SemanticIndexer {
  private queue: FileMetadata[] = [];
  private queuedPaths: Set<string> = new Set();
  private isProcessing = false;
  private totalInQueue = 0;
  private processedCount = 0;
  private activeCts?: vscode.CancellationTokenSource;
  private notifiedErrorInRun = false;

  constructor(
    private metadataStore: MetadataStore,
    private configService: ConfigService,
    private outputChannel: vscode.OutputChannel,
    private sidebarProvider?: SidebarProvider,
    private byokClient?: ByokClient
  ) {}

  queueFiles(files: FileMetadata[], workspaceRoot?: vscode.Uri, force: boolean = false): void {
    const aiCfg = this.configService.getConfig().ai;
    if (!force && !aiCfg.semanticIndexingEnabled) {
      return;
    }

    const toProcess = files.filter((f) => {
      const needsFile = !f.summary;
      const needsSymbols = f.symbols.some((s) => !s.summary);
      return (needsFile || needsSymbols) && !this.queuedPaths.has(f.filePath);
    });

    if (toProcess.length === 0) {
      return;
    }

    for (const f of toProcess) {
      this.queuedPaths.add(f.filePath);
      this.queue.push(f);
    }
    this.totalInQueue += toProcess.length;

    this.updateUI();
    void this.processQueue(workspaceRoot);
  }

  cancel(): void {
    this.activeCts?.cancel();
    this.queue = [];
    this.queuedPaths.clear();
    this.totalInQueue = 0;
    this.processedCount = 0;
    this.updateUI();
  }

  private async processQueue(workspaceRoot?: vscode.Uri): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;
    this.notifiedErrorInRun = false;
    this.activeCts = new vscode.CancellationTokenSource();
    const token = this.activeCts.token;

    try {
      while (this.queue.length > 0 && !token.isCancellationRequested) {
        const file = this.queue.shift()!;
        this.queuedPaths.delete(file.filePath);

        await this.generateSummary(file, workspaceRoot, token);
        this.processedCount++;
        this.updateUI();

        const delayMs = this.configService.getConfig().ai.semanticThrottleMs;
        if (delayMs > 0 && this.queue.length > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    } finally {
      this.activeCts.dispose();
      this.activeCts = undefined;
      this.isProcessing = false;
      this.totalInQueue = 0;
      this.processedCount = 0;
      this.updateUI();
    }
  }

  private async readSnippets(
    file: FileMetadata,
    workspaceRoot?: vscode.Uri
  ): Promise<string> {
    if (!workspaceRoot) return '';
    const maxLines = this.configService.getConfig().ai.semanticMaxSnippetLines;
    try {
      const fullPath = path.join(workspaceRoot.fsPath, file.filePath);
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(fullPath));
      const lines = Buffer.from(bytes).toString('utf-8').split(/\r?\n/);

      const chunks: string[] = [];
      for (const sym of file.symbols.filter((s) => !s.summary).slice(0, 10)) {
        const start = Math.max(0, sym.startLine - 1);
        const end = Math.min(lines.length, Math.min(sym.endLine, start + maxLines));
        chunks.push(
          `# ${sym.name} (L${sym.startLine}-${sym.endLine})\n` +
            lines.slice(start, end).join('\n')
        );
      }
      return chunks.join('\n\n');
    } catch {
      return '';
    }
  }

  private async generateSummary(
    file: FileMetadata,
    workspaceRoot: vscode.Uri | undefined,
    token: vscode.CancellationToken
  ): Promise<void> {
    try {
      const missingSymbols = file.symbols.filter((s) => !s.summary);
      const needsFileSummary = !file.summary;
      if (missingSymbols.length === 0 && !needsFileSummary) {
        return;
      }

      const aiCfg = this.configService.getConfig().ai;
      const useExplicitByok =
        aiCfg.provider === 'openai-compatible' ||
        aiCfg.provider === 'anthropic' ||
        aiCfg.provider === 'gemini';

      const selection = useExplicitByok
        ? null
        : await ModelSelector.selectForTask(
            'GENERAL',
            'summarize code symbol',
            this.outputChannel,
            aiCfg
          );

      const snippets = await this.readSnippets(file, workspaceRoot);
      const symbolNames = missingSymbols.map((s) => s.name).join(', ');
      const prompt =
        `Return raw JSON ONLY (no markdown fences) summarizing the actual behavior shown below.\n` +
        `Keys required: ${needsFileSummary ? '"__file__" (1 sentence <= 18 words)' : ''}` +
        `${missingSymbols.length > 0 ? ` and each symbol: ${symbolNames}` : ''}.\n\n` +
        `File: ${file.filePath} (${file.fileType})\n` +
        (snippets ? `Source Snippets:\n${snippets}` : `Symbols: ${symbolNames}`);

      let responseText = '';
      if (selection) {
        const messages = [vscode.LanguageModelChatMessage.User(prompt)];
        const response = await selection.model.sendRequest(messages, {}, token);
        for await (const chunk of response.text) {
          responseText += chunk;
        }
      } else if (
        aiCfg.provider !== 'vscode-lm' &&
        this.byokClient &&
        (await this.byokClient.isConfigured(aiCfg))
      ) {
        const res = await this.byokClient.sendChat(
          [{ role: 'user', content: prompt }],
          aiCfg,
          token
        );
        responseText = res.text;
      } else {
        this.outputChannel.appendLine(
          `[SemanticIndexer] Skipped ${file.filePath}: no VS Code LM or BYOK model available.`
        );
        return;
      }

      const cleanText = responseText.replace(/^```json\s*|```\s*$/g, '').trim();
      const json = JSON.parse(cleanText) as Record<string, string>;

      if (json.__file__) {
        file.summary = json.__file__;
      }
      for (const symbol of file.symbols) {
        if (!symbol.summary && json[symbol.name]) {
          symbol.summary = json[symbol.name];
        }
      }

      await this.metadataStore.saveFileMetadata(file);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.outputChannel.appendLine(
        `[SemanticIndexer] Failed for ${file.filePath}: ${msg}`
      );
      if (!this.notifiedErrorInRun) {
        this.notifiedErrorInRun = true;
        vscode.window.showWarningMessage(
          `Orchid: Background AI summarization encountered an error (${msg}). See Orchid Output for details.`
        );
      }
    }
  }

  private updateUI(): void {
    if (!this.sidebarProvider) return;
    if (this.totalInQueue === 0) {
      this.sidebarProvider.updateSemanticStatus('');
    } else {
      this.sidebarProvider.updateSemanticStatus(
        `Orchid AI Enriching: ${this.processedCount} / ${this.totalInQueue}`
      );
    }
  }
}

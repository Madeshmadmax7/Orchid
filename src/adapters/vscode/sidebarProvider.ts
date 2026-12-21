// ============================================================================
// Orchid — Sidebar Webview Provider
// ============================================================================
// Renders the Orchid dashboard with strict CSP nonce, unified branding,
// and direct actions.
// ============================================================================

import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { ProjectMetadata } from '../../core/types';
import { LicenseStatus } from './licenseManager';

export class SidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'orchid.overview';

  private view?: vscode.WebviewView;
  private projectMetadata?: ProjectMetadata;
  private isIndexing = false;
  private licenseStatus?: LicenseStatus;
  private lastAnalysisResult?: {
    fileCount: number;
    symbolCount: number;
    dependencyCount: number;
    durationMs: number;
    errors: number;
  };

  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this.view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.onDidReceiveMessage((message: { command?: string }) => {
      switch (message.command) {
        case 'analyze':
          void vscode.commands.executeCommand('orchid.analyzeProject');
          break;
        case 'reindex':
          void vscode.commands.executeCommand('orchid.reindexChanged');
          break;
        case 'enrich':
          void vscode.commands.executeCommand('orchid.enrichWithAI');
          break;
        case 'search':
          void vscode.commands.executeCommand('orchid.search');
          break;
        case 'clear':
          void vscode.commands.executeCommand('orchid.clearCache');
          break;
        case 'studio':
          void vscode.commands.executeCommand('orchid.openStudio');
          break;
        case 'copyContext':
          void vscode.commands.executeCommand('orchid.copySmartContext');
          break;
        case 'copyMcp':
          void vscode.commands.executeCommand('orchid.copyMcpConfig');
          break;
        case 'exportManifest':
          void vscode.commands.executeCommand('orchid.exportManifest');
          break;
        case 'activateLicense':
          void vscode.commands.executeCommand('orchid.activateLicense');
          break;
      }
    });

    this.updateView();
  }

  setLicenseStatus(status: LicenseStatus): void {
    this.licenseStatus = status;
    this.updateView();
  }

  setProjectMetadata(metadata: ProjectMetadata): void {
    this.projectMetadata = metadata;
    this.updateView();
  }

  setIndexing(indexing: boolean): void {
    this.isIndexing = indexing;
    this.updateView();
  }

  setAnalysisResult(result: {
    fileCount: number;
    symbolCount: number;
    dependencyCount: number;
    durationMs: number;
    errors: number;
  }): void {
    this.lastAnalysisResult = result;
    this.updateView();
  }

  clearData(): void {
    this.projectMetadata = undefined;
    this.lastAnalysisResult = undefined;
    this.updateView();
  }

  updateSemanticStatus(status: string): void {
    if (this.view) {
      void this.view.webview.postMessage({ type: 'updateSemanticStatus', status });
    }
  }

  private updateView(): void {
    if (!this.view) return;
    this.view.webview.html = this.getHtml(this.view.webview);
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    const meta = this.projectMetadata;

    const statusIcon = this.isIndexing ? '⏳' : meta ? '✓' : '○';
    const statusText = this.isIndexing ? 'Indexing...' : meta ? 'Indexed' : 'Not Indexed';
    const statusClass = this.isIndexing
      ? 'status-indexing'
      : meta
        ? 'status-indexed'
        : 'status-none';

    const projectName = meta?.projectName ?? 'No Project';
    const totalFiles = meta?.totalFiles ?? 0;
    const totalSymbols = meta?.totalSymbols ?? 0;
    const totalDeps = meta?.totalDependencies ?? 0;

    const componentTypes = meta?.componentTypes ?? {};
    const componentCount = Object.values(componentTypes).reduce(
      (sum, count) => sum + (count ?? 0),
      0
    );

    const languages = meta?.languages ?? {};
    const languageEntries = Object.entries(languages)
      .filter(([, count]) => (count ?? 0) > 0)
      .sort(([, a], [, b]) => (b ?? 0) - (a ?? 0));

    const lastAnalysis = meta?.lastFullAnalysis
      ? this.getTimeSince(meta.lastFullAnalysis)
      : 'Never';

    const duration = this.lastAnalysisResult
      ? `${(this.lastAnalysisResult.durationMs / 1000).toFixed(1)}s`
      : '';

    const palette = ['#3178c6', '#f7df1e', '#3572A5', '#00ADD8', '#DEA584', '#b07219', '#61dafb'];
    const tierText = !this.licenseStatus
      ? 'Pro Trial'
      : this.licenseStatus.tier === 'pro'
        ? 'Pro Active'
        : this.licenseStatus.tier === 'trial'
          ? `Pro Trial (${this.licenseStatus.trialDaysRemaining}d left)`
          : 'Free Tier';

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style nonce="${nonce}">
    body {
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      padding: 8px 12px 12px;
      margin: 0;
    }
    .section { margin-bottom: 16px; }
    .section-title {
      text-transform: uppercase;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.5px;
      color: var(--vscode-sideBarSectionHeader-foreground);
      margin-bottom: 8px;
      padding-bottom: 4px;
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, rgba(128,128,128,0.2));
    }
    .status-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 10px;
      border-radius: 12px;
      font-size: 12px;
      font-weight: 500;
    }
    .status-indexed { background: rgba(40, 167, 69, 0.15); color: #28a745; }
    .status-indexing { background: rgba(255, 193, 7, 0.15); color: #ffc107; }
    .status-none { background: rgba(128, 128, 128, 0.15); color: var(--vscode-descriptionForeground); }
    .stat-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .stat-card {
      background: var(--vscode-editor-background);
      border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.2));
      border-radius: 6px;
      padding: 10px;
      text-align: center;
    }
    .stat-value { font-size: 20px; font-weight: 700; color: var(--vscode-textLink-foreground); }
    .stat-label {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      text-transform: uppercase;
      letter-spacing: 0.3px;
      margin-top: 2px;
    }
    .info-row { display: flex; justify-content: space-between; align-items: center; padding: 4px 0; font-size: 12px; }
    .info-label { color: var(--vscode-descriptionForeground); }
    .info-value { color: var(--vscode-foreground); font-weight: 500; }
    .btn {
      width: 100%;
      padding: 8px 12px;
      margin-bottom: 6px;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-family: var(--vscode-font-family);
      font-size: 12px;
      font-weight: 500;
    }
    .btn:disabled { opacity: 0.55; cursor: default; }
    .btn-primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .btn-primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
    .btn-secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
    .btn-secondary:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
    .language-bar {
      height: 6px;
      border-radius: 3px;
      background: var(--vscode-editor-background);
      overflow: hidden;
      display: flex;
      margin: 6px 0 4px;
    }
    .language-segment { height: 100%; }
    .language-legend { display: flex; flex-wrap: wrap; gap: 8px; font-size: 11px; }
    .legend-item { display: flex; align-items: center; gap: 4px; }
    .legend-dot { width: 8px; height: 8px; border-radius: 50%; }
    .empty-state { text-align: center; padding: 24px 12px; color: var(--vscode-descriptionForeground); }
    .empty-state p { margin: 8px 0; font-size: 12px; line-height: 1.5; }
    .semantic-status { margin: 8px 0; font-size: 11px; color: var(--vscode-textLink-foreground); }
  </style>
</head>
<body>
  ${
    !meta && !this.isIndexing
      ? `<div class="empty-state">
          <p><strong>Orchid Codebase Intelligence</strong></p>
          <p>Index your codebase to build a local symbol graph and optimize AI context retrieval.</p>
          <button class="btn btn-primary" data-cmd="analyze">Analyze Project</button>
        </div>`
      : `<div class="section">
          <div class="section-title">Workspace</div>
          <div class="info-row">
            <span class="info-label">Edition</span>
            <span class="info-value">${this.escapeHtml(tierText)}</span>
          </div>
          <div class="info-row">
            <span class="info-label">Project</span>
            <span class="info-value">${this.escapeHtml(projectName)}</span>
          </div>
          <div class="info-row">
            <span class="info-label">Status</span>
            <span class="status-badge ${statusClass}">${statusIcon} ${statusText}</span>
          </div>
          ${duration ? `<div class="info-row"><span class="info-label">Analysis Time</span><span class="info-value">${duration}</span></div>` : ''}
          <div class="info-row">
            <span class="info-label">Last Updated</span>
            <span class="info-value">${lastAnalysis}</span>
          </div>
        </div>

        <div id="semanticStatus" class="semantic-status"></div>

        <div class="section">
          <div class="section-title">Index</div>
          <div class="stat-grid">
            <div class="stat-card"><div class="stat-value">${this.formatNumber(totalFiles)}</div><div class="stat-label">Files</div></div>
            <div class="stat-card"><div class="stat-value">${this.formatNumber(componentCount)}</div><div class="stat-label">Components</div></div>
            <div class="stat-card"><div class="stat-value">${this.formatNumber(totalSymbols)}</div><div class="stat-label">Symbols</div></div>
            <div class="stat-card"><div class="stat-value">${this.formatNumber(totalDeps)}</div><div class="stat-label">Edges</div></div>
          </div>
        </div>

        ${
          languageEntries.length > 0
            ? `<div class="section">
                <div class="section-title">Languages</div>
                <div class="language-bar">
                  ${languageEntries
                    .map(([, count], i) => {
                      const pct = totalFiles > 0 ? ((count ?? 0) / totalFiles) * 100 : 0;
                      return `<div class="language-segment" style="width:${pct}%;background:${palette[i % palette.length]}"></div>`;
                    })
                    .join('')}
                </div>
                <div class="language-legend">
                  ${languageEntries
                    .map(([lang, count], i) => {
                      return `<span class="legend-item"><span class="legend-dot" style="background:${palette[i % palette.length]}"></span>${this.escapeHtml(lang)} (${count})</span>`;
                    })
                    .join('')}
                </div>
              </div>`
            : ''
        }

        <div class="section">
          <div class="section-title">Product Tools</div>
          <button class="btn btn-primary" data-cmd="studio" ${this.isIndexing || !meta ? 'disabled' : ''}>Open Architecture Studio</button>
          <button class="btn btn-secondary" data-cmd="copyContext" ${this.isIndexing || !meta ? 'disabled' : ''}>Copy Smart Context</button>
          <button class="btn btn-secondary" data-cmd="exportManifest" ${this.isIndexing ? 'disabled' : ''}>Export Manifest JSON</button>
          <button class="btn btn-secondary" data-cmd="copyMcp" ${this.isIndexing ? 'disabled' : ''}>Copy MCP Config</button>
        </div>

        <div class="section">
          <div class="section-title">Actions</div>
          <button class="btn btn-secondary" data-cmd="analyze" ${this.isIndexing ? 'disabled' : ''}>${this.isIndexing ? 'Analyzing...' : 'Analyze Project'}</button>
          <button class="btn btn-secondary" data-cmd="reindex" ${this.isIndexing || !meta ? 'disabled' : ''}>Reindex Changed Files</button>
          <button class="btn btn-secondary" data-cmd="search" ${this.isIndexing || !meta ? 'disabled' : ''}>Search Symbols</button>
          <button class="btn btn-secondary" data-cmd="enrich" ${this.isIndexing || !meta ? 'disabled' : ''}>Enrich Summaries (AI)</button>
          <button class="btn btn-secondary" data-cmd="activateLicense">${this.licenseStatus?.tier === 'pro' ? 'License Active' : 'Activate Pro License'}</button>
          <button class="btn btn-secondary" data-cmd="clear" ${this.isIndexing ? 'disabled' : ''}>Clear Index</button>
        </div>`
  }

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-cmd]');
      if (!btn || btn.disabled) return;
      vscode.postMessage({ command: btn.getAttribute('data-cmd') });
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (msg && msg.type === 'updateSemanticStatus') {
        const el = document.getElementById('semanticStatus');
        if (el) el.textContent = msg.status || '';
      }
    });
  </script>
</body>
</html>`;
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private formatNumber(n: number): string {
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n.toString();
  }

  private getTimeSince(timestamp: number): string {
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    if (seconds < 60) return 'Just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  }
}

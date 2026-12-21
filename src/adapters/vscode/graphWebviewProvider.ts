// ============================================================================
// Orchid — Interactive Architecture Studio WebviewPanel
// ============================================================================
// Provides a standalone zero-CDN interactive UI inside VS Code featuring:
//   1. Interactive Dependency Graph + Blast Radius Explorer
//   2. 1-Click Smart Context Packager (Markdown / XML + Token Budget)
//   3. Codebase Health Audit (Cycles, Unused Imports, Dead Exports, Hotspots)
// ============================================================================

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { ProjectIndex } from '../../core/knowledge/projectIndex';
import { DependencyGraph } from '../../core/graph/dependencyGraph';
import { ArchitectureAuditor } from '../../core/graph/architectureAuditor';
import { ContextPackager, ContextPackFormat } from '../../core/packager/contextPackager';
import { ConfigService } from './configService';
import { MetadataStore } from './metadataStore';
import { normalizePath } from '../../core/utils/fileUtils';

interface GraphPayloadNode {
  id: string;
  label: string;
  filePath: string;
  componentType: string;
  loc: number;
  symbolCount: number;
  fanIn: number;
  fanOut: number;
}

interface GraphPayloadEdge {
  source: string;
  target: string;
}

export class GraphWebviewProvider {
  private panel?: vscode.WebviewPanel;
  private workspaceRoot?: string;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly projectIndex: ProjectIndex,
    private readonly graph: DependencyGraph,
    private readonly configService: ConfigService,
    private readonly metadataStore?: MetadataStore
  ) {}

  show(workspaceRoot?: string, initialTab: 'graph' | 'packager' | 'audit' = 'graph'): void {
    this.workspaceRoot = workspaceRoot ?? this.workspaceRoot;

    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.One);
      this.pushData(initialTab);
      return;
    }

    this.panel = vscode.window.createWebviewPanel(
      'orchid.studio',
      'Orchid Architecture Studio',
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [this.extensionUri],
      }
    );

    this.panel.iconPath = vscode.Uri.joinPath(
      this.extensionUri,
      'resources',
      'icon.svg'
    );

    this.panel.onDidDispose(() => {
      this.panel = undefined;
    });

    this.panel.webview.onDidReceiveMessage(async (msg: Record<string, unknown>) => {
      await this.handleMessage(msg);
    });

    this.panel.webview.html = this.getHtml(this.panel.webview);
    setTimeout(() => this.pushData(initialTab), 60);
  }

  refresh(): void {
    if (this.panel) {
      this.pushData();
    }
  }

  private pushData(initialTab?: 'graph' | 'packager' | 'audit'): void {
    if (!this.panel) return;

    const allFiles = this.projectIndex.getAllFiles();
    const nodes: GraphPayloadNode[] = [];
    const includedIds = new Set<string>();

    // Prioritize higher-connectivity files (up to 90 nodes for crisp SVG performance)
    const scoredFiles = allFiles
      .map((f) => {
        const nodeId = `file:${f.filePath}`;
        const fanIn = this.graph
          .getIncomingEdges(nodeId)
          .filter((e) => e.type === 'IMPORTS').length;
        const fanOut = this.graph
          .getOutgoingEdges(nodeId)
          .filter((e) => e.type === 'IMPORTS').length;
        return { file: f, nodeId, fanIn, fanOut, degree: fanIn + fanOut };
      })
      .sort((a, b) => b.degree - a.degree)
      .slice(0, 90);

    for (const item of scoredFiles) {
      includedIds.add(item.nodeId);
      nodes.push({
        id: item.nodeId,
        label: path.posix.basename(item.file.filePath),
        filePath: item.file.filePath,
        componentType: item.file.fileType,
        loc: item.file.loc,
        symbolCount: item.file.symbols.length,
        fanIn: item.fanIn,
        fanOut: item.fanOut,
      });
    }

    const edges: GraphPayloadEdge[] = [];
    for (const edge of this.graph.getAllEdges()) {
      if (
        edge.type === 'IMPORTS' &&
        includedIds.has(edge.source) &&
        includedIds.has(edge.target)
      ) {
        edges.push({ source: edge.source, target: edge.target });
      }
    }

    const audit = ArchitectureAuditor.auditArchitecture(this.projectIndex, this.graph);

    void this.panel.webview.postMessage({
      type: 'studioData',
      initialTab,
      nodes,
      edges,
      audit,
    });
  }

  private readSourceSafe(relPath: string): string | undefined {
    if (!this.workspaceRoot) return undefined;
    const full = path.resolve(this.workspaceRoot, relPath);
    const rel = path.relative(this.workspaceRoot, full);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
    try {
      return fs.readFileSync(full, 'utf-8');
    } catch {
      return undefined;
    }
  }

  private async handleMessage(msg: Record<string, unknown>): Promise<void> {
    if (!this.panel) return;
    const cmd = String(msg.command ?? '');

    if (cmd === 'ready') {
      this.pushData();
      return;
    }

    if (cmd === 'openFile') {
      const relPath = String(msg.filePath ?? '');
      const line = typeof msg.line === 'number' ? Math.max(0, msg.line - 1) : 0;
      if (this.workspaceRoot && relPath) {
        const abs = path.join(this.workspaceRoot, normalizePath(relPath));
        try {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
          const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.Beside);
          const pos = new vscode.Position(line, 0);
          editor.selection = new vscode.Selection(pos, pos);
          editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        } catch {
          vscode.window.showWarningMessage(`Orchid: Could not open ${relPath}`);
        }
      }
      return;
    }

    if (cmd === 'inspectImpact') {
      const nodeId = String(msg.nodeId ?? '');
      const impact = ArchitectureAuditor.analyzeImpact(
        nodeId,
        this.projectIndex,
        this.graph,
        4
      );
      const directDeps = this.graph
        .getOutgoingEdges(nodeId)
        .filter((e) => e.type === 'IMPORTS')
        .map((e) => e.target.replace(/^file:/, ''));

      void this.panel.webview.postMessage({
        type: 'impactResult',
        impact,
        directDependencies: directDeps,
      });
      return;
    }

    if (cmd === 'buildContextPack') {
      const packager = new ContextPackager(
        this.projectIndex,
        this.graph,
        this.configService.getConfig()
      );
      const query = typeof msg.query === 'string' ? msg.query : undefined;
      const targetFiles = Array.isArray(msg.targetFiles)
        ? (msg.targetFiles as string[])
        : undefined;
      const maxTokens = typeof msg.maxTokens === 'number' ? msg.maxTokens : 6000;
      const format: ContextPackFormat = msg.format === 'xml' ? 'xml' : 'markdown';
      const includeSnippets = msg.includeSnippets !== false;
      const includeBlastRadius = msg.includeBlastRadius !== false;

      const wsRootUri = this.workspaceRoot ? vscode.Uri.file(this.workspaceRoot) : undefined;
      const wsName = this.workspaceRoot ? path.basename(this.workspaceRoot) : 'workspace';
      const manifestPath = this.metadataStore?.getManifestPath(
        wsRootUri,
        this.configService.getConfig().storage.writeManifestToWorkspace
      );

      const result = packager.package({
        query,
        targetFiles,
        maxTokens,
        format,
        includeSnippets,
        includeBlastRadius,
        manifestPath,
        projectName: wsName,
        readSource: (fp) => this.readSourceSafe(fp),
      });

      if (msg.copyToClipboard) {
        await vscode.env.clipboard.writeText(result.content);
        vscode.window.showInformationMessage(
          `Orchid: Copied ${result.tokenCount}-token context pack (${result.reductionPct}% reduction).`
        );
      }

      void this.panel.webview.postMessage({
        type: 'contextPackResult',
        result,
      });
    }
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('hex');

    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Orchid Architecture Studio</title>
  <style nonce="${nonce}">
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--vscode-font-family);
      font-size: var(--vscode-font-size);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      display: flex;
      flex-direction: column;
      height: 100vh;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 10px 16px;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
      background: var(--vscode-sideBar-background);
    }
    .brand { font-weight: 700; font-size: 14px; letter-spacing: 0.3px; }
    .tabs { display: flex; gap: 6px; }
    .tab-btn {
      background: transparent;
      border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.3));
      color: var(--vscode-foreground);
      padding: 6px 12px;
      border-radius: 4px;
      cursor: pointer;
      font-size: 12px;
    }
    .tab-btn.active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border-color: transparent;
    }
    main { flex: 1; overflow: hidden; display: flex; }
    .tab-panel { display: none; width: 100%; height: 100%; }
    .tab-panel.active { display: flex; }

    /* Graph Tab */
    .graph-canvas-wrap {
      flex: 1;
      position: relative;
      overflow: hidden;
      background: var(--vscode-editor-background);
    }
    .graph-toolbar {
      position: absolute;
      top: 10px;
      left: 10px;
      display: flex;
      gap: 6px;
      z-index: 10;
      background: var(--vscode-sideBar-background);
      padding: 6px;
      border-radius: 6px;
      border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.25));
    }
    input, select, textarea {
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.35));
      border-radius: 4px;
      padding: 5px 8px;
      font-family: inherit;
      font-size: 12px;
    }
    .btn {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      border: none;
      border-radius: 4px;
      padding: 6px 12px;
      cursor: pointer;
      font-size: 12px;
      font-weight: 500;
    }
    .btn:hover { background: var(--vscode-button-hoverBackground); }
    .btn-sec {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    svg#graphSvg { width: 100%; height: 100%; cursor: grab; }
    svg#graphSvg:active { cursor: grabbing; }
    .inspector {
      width: 320px;
      border-left: 1px solid var(--vscode-panel-border, rgba(128,128,128,0.25));
      background: var(--vscode-sideBar-background);
      padding: 14px;
      overflow-y: auto;
    }
    .inspector h3 { margin: 0 0 8px; font-size: 13px; }
    .risk-badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 10px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
    }
    .risk-high { background: rgba(220,53,69,0.2); color: #f46a77; }
    .risk-medium { background: rgba(255,193,7,0.2); color: #ffd24d; }
    .risk-low { background: rgba(40,167,69,0.2); color: #4cd46d; }
    .list-item {
      padding: 4px 6px;
      margin: 3px 0;
      border-radius: 4px;
      font-size: 12px;
      cursor: pointer;
      background: var(--vscode-editor-background);
      word-break: break-all;
    }
    .list-item:hover { background: var(--vscode-list-hoverBackground); }

    /* Packager Tab */
    .packager-wrap {
      flex-direction: column;
      padding: 16px;
      gap: 12px;
      overflow-y: auto;
    }
    .controls-row {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
    }
    .controls-row input[type="text"] { flex: 1; min-width: 240px; }
    .stats-bar {
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
      display: flex;
      gap: 16px;
      flex-wrap: wrap;
    }
    textarea#packPreview {
      flex: 1;
      min-height: 360px;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      line-height: 1.45;
      resize: none;
    }

    /* Audit Tab */
    .audit-wrap {
      flex-direction: column;
      padding: 16px;
      gap: 16px;
      overflow-y: auto;
    }
    .audit-cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
      gap: 10px;
    }
    .audit-card {
      background: var(--vscode-sideBar-background);
      border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.25));
      border-radius: 6px;
      padding: 12px;
    }
    .audit-num { font-size: 22px; font-weight: 700; color: var(--vscode-textLink-foreground); }
    .audit-lbl { font-size: 11px; color: var(--vscode-descriptionForeground); margin-top: 2px; }
    .audit-section {
      background: var(--vscode-sideBar-background);
      border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.2));
      border-radius: 6px;
      padding: 12px;
    }
    .audit-section h3 { margin: 0 0 8px; font-size: 13px; }
    .muted { color: var(--vscode-descriptionForeground); font-size: 12px; }
  </style>
</head>
<body>
  <header>
    <div class="brand">Orchid Architecture Studio</div>
    <div class="tabs">
      <button class="tab-btn active" data-tab="graph">Dependency Graph</button>
      <button class="tab-btn" data-tab="packager">Smart Context Packager</button>
      <button class="tab-btn" data-tab="audit">Health Audit</button>
    </div>
  </header>

  <main>
    <!-- TAB 1: GRAPH -->
    <section id="tab-graph" class="tab-panel active">
      <div class="graph-canvas-wrap">
        <div class="graph-toolbar">
          <input id="graphFilter" type="text" placeholder="Filter files or types..." />
          <button id="zoomInBtn" class="btn btn-sec">+</button>
          <button id="zoomOutBtn" class="btn btn-sec">-</button>
          <button id="zoomResetBtn" class="btn btn-sec">Reset</button>
        </div>
        <svg id="graphSvg" viewBox="-450 -350 900 700">
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="18" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill="rgba(160,160,160,0.65)" />
            </marker>
          </defs>
          <g id="viewport"></g>
        </svg>
      </div>
      <aside class="inspector" id="inspector">
        <h3>Node Inspector</h3>
        <p class="muted">Click any file node in the graph to inspect dependencies, blast radius, and export smart context.</p>
      </aside>
    </section>

    <!-- TAB 2: SMART CONTEXT PACKAGER -->
    <section id="tab-packager" class="tab-panel packager-wrap">
      <div class="controls-row">
        <input id="packQuery" type="text" placeholder="Describe task, symbol, or file (e.g. 'Explain verifyPayment and database error handling')..." />
        <select id="packBudget">
          <option value="2000">2k tokens</option>
          <option value="4000">4k tokens</option>
          <option value="8000" selected>8k tokens</option>
          <option value="16000">16k tokens</option>
        </select>
        <select id="packFormat">
          <option value="markdown" selected>Markdown</option>
          <option value="xml">XML (Claude)</option>
        </select>
        <label style="font-size:12px;"><input id="packSnippets" type="checkbox" checked /> Snippets</label>
        <label style="font-size:12px;"><input id="packImpact" type="checkbox" checked /> Blast Radius</label>
        <button id="previewPackBtn" class="btn btn-sec">Preview</button>
        <button id="copyPackBtn" class="btn">Copy to Clipboard</button>
      </div>
      <div id="packStats" class="stats-bar">Ready to package AST + dependency context for ChatGPT, Claude, Cursor, or Copilot.</div>
      <textarea id="packPreview" readonly placeholder="Generated smart context pack will appear here..."></textarea>
    </section>

    <!-- TAB 3: HEALTH AUDIT -->
    <section id="tab-audit" class="tab-panel audit-wrap">
      <div id="auditContent"><p class="muted">Loading architecture audit...</p></div>
    </section>
  </main>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let studioState = { nodes: [], edges: [], audit: null };
    let selectedNodeId = null;
    let pan = { x: 0, y: 0, scale: 1 };
    let isPanning = false;
    let panStart = { x: 0, y: 0 };

    const TYPE_COLORS = {
      main: '#e06c75',
      controller: '#61afef',
      service: '#98c379',
      repository: '#e5c07b',
      component: '#c678dd',
      model: '#56b6c2',
      utility: '#abb2bf',
      test: '#7f848e',
    };

    function switchTab(tabName) {
      document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-tab') === tabName);
      });
      document.querySelectorAll('.tab-panel').forEach(p => {
        p.classList.toggle('active', p.id === 'tab-' + tabName);
      });
    }

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
    });

    function applyTransform() {
      const vp = document.getElementById('viewport');
      if (vp) vp.setAttribute('transform', 'translate(' + pan.x + ',' + pan.y + ') scale(' + pan.scale + ')');
    }

    const svgEl = document.getElementById('graphSvg');
    svgEl.addEventListener('mousedown', (e) => {
      if (e.target.closest('.node-group')) return;
      isPanning = true;
      panStart = { x: e.clientX - pan.x, y: e.clientY - pan.y };
    });
    window.addEventListener('mousemove', (e) => {
      if (!isPanning) return;
      pan.x = e.clientX - panStart.x;
      pan.y = e.clientY - panStart.y;
      applyTransform();
    });
    window.addEventListener('mouseup', () => { isPanning = false; });
    svgEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      pan.scale = Math.max(0.25, Math.min(3.0, pan.scale * factor));
      applyTransform();
    }, { passive: false });

    document.getElementById('zoomInBtn').addEventListener('click', () => { pan.scale = Math.min(3, pan.scale * 1.2); applyTransform(); });
    document.getElementById('zoomOutBtn').addEventListener('click', () => { pan.scale = Math.max(0.25, pan.scale * 0.83); applyTransform(); });
    document.getElementById('zoomResetBtn').addEventListener('click', () => { pan = { x: 0, y: 0, scale: 1 }; applyTransform(); });
    document.getElementById('graphFilter').addEventListener('input', renderGraph);

    function renderGraph() {
      const vp = document.getElementById('viewport');
      vp.innerHTML = '';
      const filterText = (document.getElementById('graphFilter').value || '').toLowerCase();

      const filteredNodes = studioState.nodes.filter(n =>
        !filterText ||
        n.filePath.toLowerCase().includes(filterText) ||
        n.componentType.toLowerCase().includes(filterText)
      );

      const posMap = new Map();
      // Group nodes into concentric architectural rings by componentType
      const count = filteredNodes.length;
      const rings = count > 35 ? 2 : 1;
      filteredNodes.forEach((n, idx) => {
        const ring = rings === 2 && idx % 2 === 1 ? 1 : 0;
        const radius = ring === 0 ? Math.max(150, Math.min(260, count * 6)) : Math.max(290, Math.min(390, count * 7));
        const angle = (idx / Math.max(1, count)) * Math.PI * 2;
        posMap.set(n.id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
      });

      // Draw edges
      for (const e of studioState.edges) {
        const p1 = posMap.get(e.source);
        const p2 = posMap.get(e.target);
        if (!p1 || !p2) continue;
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', p1.x);
        line.setAttribute('y1', p1.y);
        line.setAttribute('x2', p2.x);
        line.setAttribute('y2', p2.y);
        const activeEdge = selectedNodeId && (e.source === selectedNodeId || e.target === selectedNodeId);
        line.setAttribute('stroke', activeEdge ? '#61afef' : 'rgba(150,150,150,0.32)');
        line.setAttribute('stroke-width', activeEdge ? '2' : '1');
        line.setAttribute('marker-end', 'url(#arrow)');
        vp.appendChild(line);
      }

      // Draw nodes
      for (const n of filteredNodes) {
        const pos = posMap.get(n.id);
        const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        g.setAttribute('class', 'node-group');
        g.setAttribute('transform', 'translate(' + pos.x + ',' + pos.y + ')');
        g.style.cursor = 'pointer';

        const r = Math.min(22, 10 + Math.sqrt(n.fanIn + n.fanOut) * 3);
        const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        circle.setAttribute('r', r);
        circle.setAttribute('fill', TYPE_COLORS[n.componentType] || '#89b4fa');
        circle.setAttribute('stroke', n.id === selectedNodeId ? '#ffffff' : 'rgba(0,0,0,0.35)');
        circle.setAttribute('stroke-width', n.id === selectedNodeId ? '3' : '1.5');
        g.appendChild(circle);

        const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('y', r + 13);
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('fill', 'currentColor');
        text.setAttribute('font-size', '11');
        text.textContent = n.label;
        g.appendChild(text);

        g.addEventListener('click', () => {
          selectedNodeId = n.id;
          renderGraph();
          vscode.postMessage({ command: 'inspectImpact', nodeId: n.id });
        });
        vp.appendChild(g);
      }
    }

    function renderInspector(impact, directDeps) {
      const el = document.getElementById('inspector');
      const node = studioState.nodes.find(n => n.id === impact.targetId);
      const filePath = impact.targetFilePath || impact.targetLabel;
      el.innerHTML = '';

      const title = document.createElement('h3');
      title.textContent = impact.targetLabel;
      el.appendChild(title);

      const metaP = document.createElement('p');
      metaP.className = 'muted';
      metaP.textContent = filePath + (node ? ' (' + node.componentType + ', ' + node.loc + ' LOC)' : '');
      el.appendChild(metaP);

      const risk = document.createElement('span');
      risk.className = 'risk-badge risk-' + impact.riskLevel;
      risk.textContent = 'Blast Risk: ' + impact.riskLevel;
      el.appendChild(risk);

      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;gap:6px;margin:10px 0;';
      const openBtn = document.createElement('button');
      openBtn.className = 'btn btn-sec';
      openBtn.textContent = 'Open File';
      openBtn.addEventListener('click', () => vscode.postMessage({ command: 'openFile', filePath }));
      const packBtn = document.createElement('button');
      packBtn.className = 'btn';
      packBtn.textContent = 'Copy Context';
      packBtn.addEventListener('click', () => {
        document.getElementById('packQuery').value = filePath;
        triggerPack(true, [filePath]);
      });
      actions.append(openBtn, packBtn);
      el.appendChild(actions);

      const addSection = (heading, items) => {
        const h = document.createElement('h4');
        h.style.cssText = 'margin:12px 0 4px;font-size:12px;';
        h.textContent = heading + ' (' + items.length + ')';
        el.appendChild(h);
        if (items.length === 0) {
          const m = document.createElement('div');
          m.className = 'muted';
          m.textContent = 'None';
          el.appendChild(m);
          return;
        }
        for (const item of items) {
          const row = document.createElement('div');
          row.className = 'list-item';
          row.textContent = item;
          row.addEventListener('click', () => vscode.postMessage({ command: 'openFile', filePath: item }));
          el.appendChild(row);
        }
      };

      addSection('Impacted Files (Blast Radius)', impact.impactedFiles);
      addSection('Direct Dependencies', directDeps || []);
      addSection('Impacted Entry Points', impact.impactedEntryPoints);
    }

    function renderAudit(audit) {
      const wrap = document.getElementById('auditContent');
      wrap.innerHTML = '';

      const cards = document.createElement('div');
      cards.className = 'audit-cards';
      const cardData = [
        ['Circular Imports', audit.cycles.length],
        ['Unused Imports', audit.unusedImports.length],
        ['Unreferenced Exports', audit.deadExports.length],
        ['Indexed Edges', audit.totalEdges],
      ];
      for (const [lbl, val] of cardData) {
        const c = document.createElement('div');
        c.className = 'audit-card';
        c.innerHTML = '<div class="audit-num">' + val + '</div><div class="audit-lbl">' + lbl + '</div>';
        cards.appendChild(c);
      }
      wrap.appendChild(cards);

      const makeListSection = (title, entries, formatter, onClickItem) => {
        const sec = document.createElement('div');
        sec.className = 'audit-section';
        const h = document.createElement('h3');
        h.textContent = title + ' (' + entries.length + ')';
        sec.appendChild(h);
        if (entries.length === 0) {
          const p = document.createElement('p');
          p.className = 'muted';
          p.textContent = 'No issues detected.';
          sec.appendChild(p);
        } else {
          for (const entry of entries.slice(0, 40)) {
            const row = document.createElement('div');
            row.className = 'list-item';
            row.textContent = formatter(entry);
            if (onClickItem) row.addEventListener('click', () => onClickItem(entry));
            sec.appendChild(row);
          }
        }
        wrap.appendChild(sec);
      };

      makeListSection('Circular Import Cycles', audit.cycles, c => c.join(' → '), c => {
        vscode.postMessage({ command: 'openFile', filePath: c[0] });
      });
      makeListSection('Unused Imports', audit.unusedImports, u => u.filePath + ': {' + u.specifiers.join(', ') + '} from ' + u.source, u => {
        vscode.postMessage({ command: 'openFile', filePath: u.filePath });
      });
      makeListSection('Unreferenced Exports (Dead-Code Candidates)', audit.deadExports, d => d.filePath + ':L' + d.startLine + ' — ' + d.symbolKind + ' ' + d.symbolName, d => {
        vscode.postMessage({ command: 'openFile', filePath: d.filePath, line: d.startLine });
      });
      makeListSection('Coupling Hotspots', audit.hotspots, h => h.filePath + ' [' + h.componentType + '] — fan-in: ' + h.fanIn + ', fan-out: ' + h.fanOut, h => {
        vscode.postMessage({ command: 'openFile', filePath: h.filePath });
      });
    }

    function triggerPack(copyToClipboard, targetFiles) {
      vscode.postMessage({
        command: 'buildContextPack',
        query: document.getElementById('packQuery').value,
        targetFiles: targetFiles || undefined,
        maxTokens: Number(document.getElementById('packBudget').value),
        format: document.getElementById('packFormat').value,
        includeSnippets: document.getElementById('packSnippets').checked,
        includeBlastRadius: document.getElementById('packImpact').checked,
        copyToClipboard,
      });
    }

    document.getElementById('previewPackBtn').addEventListener('click', () => triggerPack(false));
    document.getElementById('copyPackBtn').addEventListener('click', () => triggerPack(true));

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'studioData') {
        studioState.nodes = msg.nodes || [];
        studioState.edges = msg.edges || [];
        studioState.audit = msg.audit;
        renderGraph();
        if (msg.audit) renderAudit(msg.audit);
        if (msg.initialTab) switchTab(msg.initialTab);
      } else if (msg.type === 'impactResult') {
        renderInspector(msg.impact, msg.directDependencies);
      } else if (msg.type === 'contextPackResult') {
        const r = msg.result;
        document.getElementById('packPreview').value = r.content;
        document.getElementById('packStats').textContent =
          'Tokens: ~' + r.tokenCount + ' (vs ' + r.rawFilesTokenCount + ' raw tokens, ' + r.reductionPct + '% reduction) | Files: ' + r.includedFiles.length + ' | Snippets: ' + r.snippetCount;
      }
    });

    vscode.postMessage({ command: 'ready' });
  </script>
</body>
</html>`;
  }
}

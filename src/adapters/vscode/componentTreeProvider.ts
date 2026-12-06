// ============================================================================
// Orchid — Component Tree Provider
// ============================================================================
// TreeDataProvider for the Component Explorer sidebar view.
// Supports expanding Category -> File -> Parent Symbol -> Child Members.
// ============================================================================

import * as vscode from 'vscode';
import * as path from 'path';
import { ComponentType, SymbolInfo, SymbolKind } from '../../core/types';
import { ProjectIndex } from '../../core/knowledge/projectIndex';
import { normalizePath } from '../../core/utils/fileUtils';

type TreeItemType = 'category' | 'file' | 'symbol';

interface TreeItemData {
  type: TreeItemType;
  label: string;
  componentType?: ComponentType;
  relativePath?: string;
  absolutePath?: string;
  symbolInfo?: SymbolInfo;
}

class ComponentTreeItem extends vscode.TreeItem {
  constructor(
    public readonly data: TreeItemData,
    collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(data.label, collapsibleState);

    switch (data.type) {
      case 'category':
        this.iconPath = this.getCategoryIcon(data.componentType!);
        this.contextValue = 'category';
        break;

      case 'file':
        this.iconPath = vscode.ThemeIcon.File;
        this.contextValue = 'file';
        this.resourceUri = data.absolutePath
          ? vscode.Uri.file(data.absolutePath)
          : undefined;
        if (data.relativePath) {
          const dir = path.posix.dirname(normalizePath(data.relativePath));
          this.description = dir === '.' ? '' : dir;
        }
        if (data.absolutePath) {
          this.command = {
            command: 'vscode.open',
            title: 'Open File',
            arguments: [vscode.Uri.file(data.absolutePath)],
          };
        }
        break;

      case 'symbol':
        this.iconPath = this.getSymbolIcon(data.symbolInfo!.kind);
        this.contextValue = 'symbol';
        this.description = this.getSymbolDescription(data.symbolInfo!);
        this.tooltip = data.symbolInfo!.summary ?? data.symbolInfo!.name;
        if (data.absolutePath && data.symbolInfo) {
          const line = Math.max(0, data.symbolInfo.startLine - 1);
          this.command = {
            command: 'vscode.open',
            title: 'Go to Symbol',
            arguments: [
              vscode.Uri.file(data.absolutePath),
              {
                selection: new vscode.Range(line, 0, line, 0),
              },
            ],
          };
        }
        break;
    }
  }

  private getCategoryIcon(type: ComponentType): vscode.ThemeIcon {
    const iconMap: Partial<Record<ComponentType, string>> = {
      service: 'server-process',
      controller: 'globe',
      repository: 'database',
      component: 'symbol-misc',
      utility: 'wrench',
      middleware: 'layers',
      hook: 'link',
      module: 'package',
      model: 'symbol-structure',
      gateway: 'plug',
      handler: 'terminal',
      test: 'beaker',
      config: 'gear',
      guard: 'shield',
      main: 'home',
      interface: 'symbol-interface',
      type: 'symbol-class',
      enum: 'symbol-enum',
      constant: 'symbol-constant',
    };
    return new vscode.ThemeIcon(iconMap[type] ?? 'file');
  }

  private getSymbolIcon(kind: SymbolKind): vscode.ThemeIcon {
    const iconMap: Record<SymbolKind, string> = {
      class: 'symbol-class',
      function: 'symbol-method',
      method: 'symbol-method',
      property: 'symbol-property',
      interface: 'symbol-interface',
      type: 'symbol-class',
      enum: 'symbol-enum',
      variable: 'symbol-variable',
      constant: 'symbol-constant',
      constructor: 'symbol-method',
      getter: 'symbol-property',
      setter: 'symbol-property',
      namespace: 'symbol-namespace',
      'react-component': 'symbol-misc',
    };
    return new vscode.ThemeIcon(iconMap[kind] ?? 'symbol-misc');
  }

  private getSymbolDescription(symbol: SymbolInfo): string {
    let desc: string = symbol.kind;
    if (symbol.parameters) {
      desc += `(${symbol.parameters.length})`;
    }
    if (symbol.isAsync) desc = `async ${desc}`;
    if (symbol.isStatic) desc = `static ${desc}`;
    return desc;
  }
}

export class ComponentTreeProvider
  implements vscode.TreeDataProvider<ComponentTreeItem>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    ComponentTreeItem | undefined | null | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private projectIndex?: ProjectIndex;
  private workspaceRoot?: string;

  setProjectIndex(index: ProjectIndex, workspaceRoot: string): void {
    this.projectIndex = index;
    this.workspaceRoot = workspaceRoot;
    this.refresh();
  }

  clearData(): void {
    this.projectIndex = undefined;
    this.workspaceRoot = undefined;
    this.refresh();
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: ComponentTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: ComponentTreeItem): Thenable<ComponentTreeItem[]> {
    if (!this.projectIndex) {
      return Promise.resolve([]);
    }

    if (!element) {
      return Promise.resolve(this.getCategories());
    }

    if (element.data.type === 'category' && element.data.componentType) {
      return Promise.resolve(this.getFilesInCategory(element.data.componentType));
    }

    if (element.data.type === 'file' && element.data.relativePath) {
      return Promise.resolve(
        this.getTopSymbolsInFile(
          element.data.relativePath,
          element.data.absolutePath!
        )
      );
    }

    if (
      element.data.type === 'symbol' &&
      element.data.relativePath &&
      element.data.symbolInfo
    ) {
      return Promise.resolve(
        this.getChildSymbols(
          element.data.relativePath,
          element.data.absolutePath!,
          element.data.symbolInfo.name
        )
      );
    }

    return Promise.resolve([]);
  }

  private getCategories(): ComponentTreeItem[] {
    if (!this.projectIndex) return [];

    const dist = this.projectIndex.getComponentTypeDistribution();
    const sortedTypes = Object.entries(dist)
      .filter(([, count]) => (count ?? 0) > 0)
      .sort(([, a], [, b]) => (b ?? 0) - (a ?? 0));

    return sortedTypes.map(([type, count]) => {
      const label = `${this.formatTypeName(type as ComponentType)} (${count})`;
      return new ComponentTreeItem(
        {
          type: 'category',
          label,
          componentType: type as ComponentType,
        },
        vscode.TreeItemCollapsibleState.Collapsed
      );
    });
  }

  private getFilesInCategory(type: ComponentType): ComponentTreeItem[] {
    if (!this.projectIndex || !this.workspaceRoot) return [];

    const filePaths = this.projectIndex.getFilesByType(type);
    return filePaths.map((relPath) => {
      const normalizedRel = normalizePath(relPath);
      const fileName = path.posix.basename(normalizedRel);
      const absPath = path.join(this.workspaceRoot!, normalizedRel);
      return new ComponentTreeItem(
        {
          type: 'file',
          label: fileName,
          relativePath: normalizedRel,
          absolutePath: absPath,
          componentType: type,
        },
        vscode.TreeItemCollapsibleState.Collapsed
      );
    });
  }

  private getTopSymbolsInFile(
    relativePath: string,
    absolutePath: string
  ): ComponentTreeItem[] {
    if (!this.projectIndex) return [];
    const file = this.projectIndex.getFile(relativePath);
    if (!file) return [];

    return file.symbols
      .filter((s) => !s.parentSymbol)
      .map((symbol) => {
        const hasChildren = file.symbols.some(
          (s) => s.parentSymbol === symbol.name
        );
        const label = symbol.parameters
          ? `${symbol.name}(${symbol.parameters.map((p) => p.split(':')[0].trim()).join(', ')})`
          : symbol.name;

        return new ComponentTreeItem(
          {
            type: 'symbol',
            label,
            relativePath,
            absolutePath,
            symbolInfo: symbol,
          },
          hasChildren
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None
        );
      });
  }

  private getChildSymbols(
    relativePath: string,
    absolutePath: string,
    parentName: string
  ): ComponentTreeItem[] {
    if (!this.projectIndex) return [];
    const file = this.projectIndex.getFile(relativePath);
    if (!file) return [];

    return file.symbols
      .filter((s) => s.parentSymbol === parentName)
      .map((symbol) => {
        const label = symbol.parameters
          ? `${symbol.name}(${symbol.parameters.map((p) => p.split(':')[0].trim()).join(', ')})`
          : symbol.name;

        return new ComponentTreeItem(
          {
            type: 'symbol',
            label,
            relativePath,
            absolutePath,
            symbolInfo: symbol,
          },
          vscode.TreeItemCollapsibleState.None
        );
      });
  }

  private formatTypeName(type: ComponentType): string {
    const names: Record<ComponentType, string> = {
      service: 'Services',
      controller: 'Controllers',
      repository: 'Repositories',
      component: 'Components',
      utility: 'Utilities',
      middleware: 'Middleware',
      hook: 'Hooks',
      module: 'Modules',
      model: 'Models',
      gateway: 'Gateways',
      handler: 'Handlers',
      test: 'Tests',
      config: 'Configuration',
      decorator: 'Decorators',
      guard: 'Guards',
      pipe: 'Pipes',
      interceptor: 'Interceptors',
      interface: 'Interfaces',
      enum: 'Enums',
      type: 'Types',
      constant: 'Constants',
      main: 'Entry Points',
      unknown: 'Other',
    };
    return names[type] ?? type;
  }
}

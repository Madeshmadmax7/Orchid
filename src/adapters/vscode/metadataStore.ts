// ============================================================================
// Orchid — Metadata Store
// ============================================================================
// Persists analysis results either inside VS Code's extension storage
// (default: keeps user git working trees clean) or inside `.orchid/` when
// workspace mode is chosen.
// ============================================================================

import * as vscode from 'vscode';
import {
  FileMetadata,
  ProjectMetadata,
  ProjectManifest,
  SerializedGraph,
  WORKSPACE_STORAGE_DIR,
  FILES_DIR,
  PROJECT_FILE,
  GRAPH_FILE,
  MANIFEST_FILE,
} from '../../core/types';
import { StorageMode } from '../../core/config/orchidConfig';
import { pathToStorageKey, normalizePath, computeHash } from '../../core/utils/fileUtils';

export class MetadataStore {
  private storageUri: vscode.Uri;
  private filesUri: vscode.Uri;

  constructor(
    private readonly extensionStorageUri: vscode.Uri,
    private readonly workspaceRoot?: vscode.Uri,
    private mode: StorageMode = 'extension'
  ) {
    const { storage, files } = this.computePaths(mode);
    this.storageUri = storage;
    this.filesUri = files;
  }

  private computePaths(mode: StorageMode): { storage: vscode.Uri; files: vscode.Uri } {
    let storage: vscode.Uri;
    if (mode === 'workspace' && this.workspaceRoot) {
      storage = vscode.Uri.joinPath(this.workspaceRoot, WORKSPACE_STORAGE_DIR);
    } else if (this.workspaceRoot) {
      const wsKey = computeHash(this.workspaceRoot.fsPath);
      storage = vscode.Uri.joinPath(this.extensionStorageUri, 'workspaces', wsKey);
    } else {
      storage = this.extensionStorageUri;
    }
    return {
      storage,
      files: vscode.Uri.joinPath(storage, FILES_DIR),
    };
  }

  setMode(mode: StorageMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    const { storage, files } = this.computePaths(mode);
    this.storageUri = storage;
    this.filesUri = files;
  }

  async initialize(): Promise<void> {
    try {
      await vscode.workspace.fs.createDirectory(this.storageUri);
      await vscode.workspace.fs.createDirectory(this.filesUri);
    } catch {
      // Directories may already exist
    }
  }

  async saveFileMetadata(metadata: FileMetadata): Promise<void> {
    await this.initialize();
    const key = pathToStorageKey(metadata.filePath);
    const fileUri = vscode.Uri.joinPath(this.filesUri, `${key}.json`);
    const content = JSON.stringify(metadata, null, 2);
    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(content, 'utf-8'));
  }

  async loadFileMetadata(filePath: string): Promise<FileMetadata | null> {
    const key = pathToStorageKey(filePath);
    const fileUri = vscode.Uri.joinPath(this.filesUri, `${key}.json`);
    try {
      const data = await vscode.workspace.fs.readFile(fileUri);
      const metadata = JSON.parse(Buffer.from(data).toString('utf-8')) as FileMetadata;
      return this.migrateFileMetadata(metadata);
    } catch {
      return null;
    }
  }

  async loadAllFileMetadata(): Promise<FileMetadata[]> {
    const results: FileMetadata[] = [];
    try {
      const entries = await vscode.workspace.fs.readDirectory(this.filesUri);
      for (const [name, type] of entries) {
        if (type === vscode.FileType.File && name.endsWith('.json')) {
          const fileUri = vscode.Uri.joinPath(this.filesUri, name);
          try {
            const data = await vscode.workspace.fs.readFile(fileUri);
            const metadata = JSON.parse(Buffer.from(data).toString('utf-8')) as FileMetadata;
            results.push(this.migrateFileMetadata(metadata));
          } catch {
            // Skip corrupted metadata files
          }
        }
      }
    } catch {
      // Directory does not exist yet
    }
    return results;
  }

  private migrateFileMetadata(metadata: FileMetadata): FileMetadata {
    if (!metadata) return metadata;
    const normalizedPath = normalizePath(metadata.filePath);
    metadata.filePath = normalizedPath;

    if (metadata.symbols && metadata.symbols.length > 0 && !metadata.symbols[0].id) {
      for (const symbol of metadata.symbols) {
        const parentPart = symbol.parentSymbol ? `${symbol.parentSymbol}.` : '';
        symbol.id = `${normalizedPath}#${parentPart}${symbol.name}:${symbol.kind}`;
      }
    }
    return metadata;
  }

  async isStale(filePath: string, currentHash: string): Promise<boolean> {
    const existing = await this.loadFileMetadata(filePath);
    return !existing || existing.hash !== currentHash;
  }

  async removeFileMetadata(filePath: string): Promise<void> {
    const key = pathToStorageKey(filePath);
    const fileUri = vscode.Uri.joinPath(this.filesUri, `${key}.json`);
    try {
      await vscode.workspace.fs.delete(fileUri);
    } catch {
      // Ignore missing file
    }
  }

  async saveProjectMetadata(metadata: ProjectMetadata): Promise<void> {
    await this.initialize();
    const fileUri = vscode.Uri.joinPath(this.storageUri, PROJECT_FILE);
    const content = JSON.stringify(metadata, null, 2);
    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(content, 'utf-8'));
  }

  async loadProjectMetadata(): Promise<ProjectMetadata | null> {
    const fileUri = vscode.Uri.joinPath(this.storageUri, PROJECT_FILE);
    try {
      const data = await vscode.workspace.fs.readFile(fileUri);
      return JSON.parse(Buffer.from(data).toString('utf-8')) as ProjectMetadata;
    } catch {
      return null;
    }
  }

  async saveGraph(graph: SerializedGraph): Promise<void> {
    await this.initialize();
    const fileUri = vscode.Uri.joinPath(this.storageUri, GRAPH_FILE);
    const content = JSON.stringify(graph, null, 2);
    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(content, 'utf-8'));
  }

  async loadGraph(): Promise<SerializedGraph | null> {
    const fileUri = vscode.Uri.joinPath(this.storageUri, GRAPH_FILE);
    try {
      const data = await vscode.workspace.fs.readFile(fileUri);
      return JSON.parse(Buffer.from(data).toString('utf-8')) as SerializedGraph;
    } catch {
      return null;
    }
  }

  async saveManifest(
    manifest: ProjectManifest,
    alsoWriteWorkspace: boolean = false,
    workspaceRootOverride?: vscode.Uri
  ): Promise<vscode.Uri> {
    await this.initialize();
    const content = JSON.stringify(manifest);
    const fileUri = vscode.Uri.joinPath(this.storageUri, MANIFEST_FILE);
    await vscode.workspace.fs.writeFile(fileUri, Buffer.from(content, 'utf-8'));

    const targetRoot = workspaceRootOverride ?? this.workspaceRoot;
    if (alsoWriteWorkspace && targetRoot && this.mode !== 'workspace') {
      const wsDir = vscode.Uri.joinPath(targetRoot, WORKSPACE_STORAGE_DIR);
      try {
        await vscode.workspace.fs.createDirectory(wsDir);
      } catch {
        // Directory may already exist
      }
      const wsManifestUri = vscode.Uri.joinPath(wsDir, MANIFEST_FILE);
      await vscode.workspace.fs.writeFile(wsManifestUri, Buffer.from(content, 'utf-8'));
      return wsManifestUri;
    }

    return fileUri;
  }

  async loadManifest(): Promise<ProjectManifest | null> {
    const fileUri = vscode.Uri.joinPath(this.storageUri, MANIFEST_FILE);
    try {
      const data = await vscode.workspace.fs.readFile(fileUri);
      return JSON.parse(Buffer.from(data).toString('utf-8')) as ProjectManifest;
    } catch {
      return null;
    }
  }

  getManifestPath(workspaceRootOverride?: vscode.Uri, preferWorkspace: boolean = false): string {
    const targetRoot = workspaceRootOverride ?? this.workspaceRoot;
    if ((this.mode === 'workspace' || preferWorkspace) && targetRoot) {
      return vscode.Uri.joinPath(targetRoot, WORKSPACE_STORAGE_DIR, MANIFEST_FILE).fsPath;
    }
    return vscode.Uri.joinPath(this.storageUri, MANIFEST_FILE).fsPath;
  }

  async clear(): Promise<void> {
    try {
      await vscode.workspace.fs.delete(this.storageUri, { recursive: true });
    } catch {
      // Already clean
    }
  }

  async hasData(): Promise<boolean> {
    return (await this.loadProjectMetadata()) !== null;
  }

  getStoragePath(): string {
    return this.storageUri.fsPath;
  }
}

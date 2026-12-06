// ============================================================================
// Orchid — In-Memory Project Index
// ============================================================================
// Fast lookup structure for files, symbols, exports, and distributions.
// ============================================================================

import {
  FileMetadata,
  SymbolInfo,
  ComponentType,
  Language,
  ProjectMetadata,
  SCHEMA_VERSION,
} from '../types';
import { normalizePath } from '../utils/fileUtils';

export interface SymbolLocation {
  symbolInfo: SymbolInfo;
  filePath: string;
}

export class ProjectIndex {
  private filesByPath: Map<string, FileMetadata> = new Map();
  private symbolsByName: Map<string, SymbolLocation[]> = new Map();
  private symbolById: Map<string, SymbolLocation> = new Map();
  private filesByType: Map<ComponentType, string[]> = new Map();
  private exportsByFile: Map<string, string[]> = new Map();
  private exportToFiles: Map<string, string[]> = new Map();
  private languageCounts: Map<Language, number> = new Map();
  private typeCounts: Map<ComponentType, number> = new Map();

  build(files: FileMetadata[]): void {
    this.clear();
    for (const file of files) {
      this.addFile(file);
    }
  }

  addFile(file: FileMetadata): void {
    const normalizedPath = normalizePath(file.filePath);
    if (this.filesByPath.has(normalizedPath)) {
      this.removeFile(normalizedPath);
    }

    this.filesByPath.set(normalizedPath, file);

    for (const symbol of file.symbols) {
      const loc: SymbolLocation = {
        symbolInfo: symbol,
        filePath: normalizedPath,
      };

      if (!this.symbolsByName.has(symbol.name)) {
        this.symbolsByName.set(symbol.name, []);
      }
      this.symbolsByName.get(symbol.name)!.push(loc);
      this.symbolById.set(symbol.id, loc);
    }

    if (!this.filesByType.has(file.fileType)) {
      this.filesByType.set(file.fileType, []);
    }
    this.filesByType.get(file.fileType)!.push(normalizedPath);

    const exportNames = file.exports
      .filter((e) => e.name !== '*')
      .map((e) => e.name);
    this.exportsByFile.set(normalizedPath, exportNames);
    for (const name of exportNames) {
      if (!this.exportToFiles.has(name)) {
        this.exportToFiles.set(name, []);
      }
      const list = this.exportToFiles.get(name)!;
      if (!list.includes(normalizedPath)) {
        list.push(normalizedPath);
      }
    }

    this.languageCounts.set(
      file.language,
      (this.languageCounts.get(file.language) ?? 0) + 1
    );
    this.typeCounts.set(
      file.fileType,
      (this.typeCounts.get(file.fileType) ?? 0) + 1
    );
  }

  removeFile(filePath: string): void {
    const normalizedPath = normalizePath(filePath);
    const file = this.filesByPath.get(normalizedPath);
    if (!file) {
      return;
    }

    for (const symbol of file.symbols) {
      const locations = this.symbolsByName.get(symbol.name);
      if (locations) {
        const filtered = locations.filter((loc) => loc.filePath !== normalizedPath);
        if (filtered.length === 0) {
          this.symbolsByName.delete(symbol.name);
        } else {
          this.symbolsByName.set(symbol.name, filtered);
        }
      }
      this.symbolById.delete(symbol.id);
    }

    const typePaths = this.filesByType.get(file.fileType);
    if (typePaths) {
      this.filesByType.set(
        file.fileType,
        typePaths.filter((p) => p !== normalizedPath)
      );
    }

    const exports = this.exportsByFile.get(normalizedPath) ?? [];
    for (const name of exports) {
      const files = this.exportToFiles.get(name);
      if (files) {
        const filtered = files.filter((f) => f !== normalizedPath);
        if (filtered.length === 0) {
          this.exportToFiles.delete(name);
        } else {
          this.exportToFiles.set(name, filtered);
        }
      }
    }
    this.exportsByFile.delete(normalizedPath);

    const langCount = this.languageCounts.get(file.language) ?? 0;
    if (langCount > 1) {
      this.languageCounts.set(file.language, langCount - 1);
    } else {
      this.languageCounts.delete(file.language);
    }

    const typeCount = this.typeCounts.get(file.fileType) ?? 0;
    if (typeCount > 1) {
      this.typeCounts.set(file.fileType, typeCount - 1);
    } else {
      this.typeCounts.delete(file.fileType);
    }

    this.filesByPath.delete(normalizedPath);
  }

  searchSymbols(query: string): SymbolLocation[] {
    const lowerQuery = query.toLowerCase();
    const results: SymbolLocation[] = [];
    for (const [name, locations] of this.symbolsByName) {
      if (name.toLowerCase().includes(lowerQuery)) {
        results.push(...locations);
      }
    }
    return results;
  }

  getSymbol(name: string): SymbolLocation[] {
    return this.symbolsByName.get(name) ?? [];
  }

  getSymbolById(id: string): SymbolLocation | undefined {
    return this.symbolById.get(id);
  }

  getFile(filePath: string): FileMetadata | undefined {
    return this.filesByPath.get(normalizePath(filePath));
  }

  getFilesByType(type: ComponentType): string[] {
    return this.filesByType.get(type) ?? [];
  }

  getFileForExport(symbolName: string): string | undefined {
    return this.exportToFiles.get(symbolName)?.[0];
  }

  getFilesForExport(symbolName: string): string[] {
    return this.exportToFiles.get(symbolName) ?? [];
  }

  getAllFilePaths(): string[] {
    return Array.from(this.filesByPath.keys());
  }

  getAllFiles(): FileMetadata[] {
    return Array.from(this.filesByPath.values());
  }

  get totalFiles(): number {
    return this.filesByPath.size;
  }

  get totalSymbols(): number {
    let count = 0;
    for (const locations of this.symbolsByName.values()) {
      count += locations.length;
    }
    return count;
  }

  getLanguageDistribution(): Partial<Record<Language, number>> {
    const result: Partial<Record<Language, number>> = {};
    for (const [lang, count] of this.languageCounts) {
      result[lang] = count;
    }
    return result;
  }

  getComponentTypeDistribution(): Partial<Record<ComponentType, number>> {
    const result: Partial<Record<ComponentType, number>> = {};
    for (const [type, count] of this.typeCounts) {
      result[type] = count;
    }
    return result;
  }

  toProjectMetadata(
    projectName: string,
    rootPath: string,
    dependencyCount: number
  ): ProjectMetadata {
    return {
      projectName,
      rootPath,
      languages: this.getLanguageDistribution(),
      totalFiles: this.totalFiles,
      totalSymbols: this.totalSymbols,
      totalDependencies: dependencyCount,
      lastFullAnalysis: Date.now(),
      lastIncrementalUpdate: Date.now(),
      componentTypes: this.getComponentTypeDistribution(),
      version: SCHEMA_VERSION,
    };
  }

  clear(): void {
    this.filesByPath.clear();
    this.symbolsByName.clear();
    this.symbolById.clear();
    this.filesByType.clear();
    this.exportsByFile.clear();
    this.exportToFiles.clear();
    this.languageCounts.clear();
    this.typeCounts.clear();
  }
}

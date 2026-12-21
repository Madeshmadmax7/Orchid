// ============================================================================
// Orchid — Core Shared Types
// ============================================================================

/**
 * Supported programming languages.
 */
export type Language =
  | 'typescript'
  | 'javascript'
  | 'typescriptreact'
  | 'javascriptreact'
  | 'python'
  | 'go'
  | 'rust'
  | 'java'
  | 'unknown';

/**
 * Component classification for files.
 */
export type ComponentType =
  | 'service'
  | 'controller'
  | 'repository'
  | 'component'
  | 'utility'
  | 'middleware'
  | 'hook'
  | 'module'
  | 'model'
  | 'gateway'
  | 'handler'
  | 'test'
  | 'config'
  | 'decorator'
  | 'guard'
  | 'pipe'
  | 'interceptor'
  | 'interface'
  | 'enum'
  | 'type'
  | 'constant'
  | 'main'
  | 'unknown';

/**
 * Symbol kinds extracted from source code.
 */
export type SymbolKind =
  | 'class'
  | 'function'
  | 'method'
  | 'property'
  | 'interface'
  | 'type'
  | 'enum'
  | 'variable'
  | 'constant'
  | 'constructor'
  | 'getter'
  | 'setter'
  | 'namespace'
  | 'react-component';

/**
 * Relationship types for the dependency graph.
 */
export type RelationshipType =
  | 'IMPORTS'
  | 'EXPORTS'
  | 'CALLS'
  | 'USES'
  | 'EXTENDS'
  | 'IMPLEMENTS'
  | 'DEPENDS_ON'
  | 'QUERIES'
  | 'CALLS_API'
  | 'RENDERS'
  | 'COMPOSES'
  | 'CONTAINS';

// ============================================================================
// Symbol Information
// ============================================================================

export interface SymbolInfo {
  /** Stable unique identifier (filePath#parent.name:kind) */
  id: string;
  /** Content hash of the symbol body for incremental indexing */
  hash?: string;
  /** Symbol name */
  name: string;
  /** Kind of symbol */
  kind: SymbolKind;
  /** Start line (1-indexed) */
  startLine: number;
  /** End line (1-indexed) */
  endLine: number;
  /** Parameter names/types (for functions/methods) */
  parameters?: string[];
  /** Return type or property type as string */
  returnType?: string;
  /** Whether the symbol is exported */
  isExported: boolean;
  /** Whether the symbol is async */
  isAsync?: boolean;
  /** Whether the symbol is static (for methods/properties) */
  isStatic?: boolean;
  /** Parent symbol name (e.g., class or object name for members) */
  parentSymbol?: string;
  /** Decorators applied to this symbol */
  decorators?: string[];
  /** Heritage clauses (extends/implements) */
  heritage?: {
    extends?: string[];
    implements?: string[];
  };
  /** Outgoing calls from this symbol (e.g., 'this.paymentService.verify') */
  calls?: string[];
  /** Error signals (e.g., thrown/raised error messages or types) */
  throws?: string[];
  /** Extracted doc summary or AI-enriched description */
  summary?: string;
}

// ============================================================================
// Import / Export Information
// ============================================================================

export interface ImportInfo {
  /** Module specifier (e.g., './payment.service', '@/db', or 'fastapi') */
  source: string;
  /** Imported specifier names */
  specifiers: string[];
  /** Whether this is a default/module import */
  isDefault: boolean;
  /** Whether this is a namespace import (import * as X) */
  isNamespace: boolean;
  /** The namespace/default name if applicable */
  defaultOrNamespaceName?: string;
  /** Resolved workspace-relative path (undefined if external) */
  resolvedPath?: string;
  /** Whether the import refers to a local workspace module */
  isLocal: boolean;
  /** True if none of the specifiers appear used in the file */
  isUnused?: boolean;
}

export interface ExportInfo {
  /** Exported name */
  name: string;
  /** Kind of exported symbol */
  kind: SymbolKind;
  /** Whether this is a default export */
  isDefault: boolean;
  /** Whether this is a re-export */
  isReExport: boolean;
  /** Source module for re-exports */
  reExportSource?: string;
}

// ============================================================================
// File Metadata
// ============================================================================

export interface FileMetadata {
  /** Path relative to workspace root (forward-slash normalized) */
  filePath: string;
  /** Detected programming language */
  language: Language;
  /** Classified component type */
  fileType: ComponentType;
  /** Extracted symbols */
  symbols: SymbolInfo[];
  /** Import declarations */
  imports: ImportInfo[];
  /** Export declarations */
  exports: ExportInfo[];
  /** Content hash (SHA-256 prefix) for change detection */
  hash: string;
  /** Timestamp of last analysis */
  lastAnalyzed: number;
  /** Lines of code (non-empty lines) */
  loc: number;
  /** Raw character length of the file */
  charCount?: number;
  /** AI-generated or docstring-derived file summary */
  summary?: string;
}

// ============================================================================
// Dependency Graph
// ============================================================================

export interface DependencyEdge {
  /** Source node ID */
  source: string;
  /** Target node ID */
  target: string;
  /** Relationship type */
  type: RelationshipType;
  /** Optional metadata about the edge */
  metadata?: Record<string, string>;
}

export interface GraphNode {
  /** Unique node identifier */
  id: string;
  /** Display label */
  label: string;
  /** Node kind */
  kind: 'file' | SymbolKind;
  /** Workspace-relative file path */
  filePath?: string;
  /** Component type if applicable */
  componentType?: ComponentType;
}

export interface SerializedGraph {
  nodes: GraphNode[];
  edges: DependencyEdge[];
  version: string;
}

// ============================================================================
// Project Metadata & Analysis Results
// ============================================================================

export interface ProjectMetadata {
  /** Project name (workspace folder name) */
  projectName: string;
  /** Absolute path to workspace root */
  rootPath: string;
  /** Language distribution (language -> file count) */
  languages: Partial<Record<Language, number>>;
  /** Total number of indexed files */
  totalFiles: number;
  /** Total number of extracted symbols */
  totalSymbols: number;
  /** Total number of dependency edges */
  totalDependencies: number;
  /** Timestamp of last full analysis */
  lastFullAnalysis: number;
  /** Timestamp of last incremental update */
  lastIncrementalUpdate: number;
  /** Component type distribution */
  componentTypes: Partial<Record<ComponentType, number>>;
  /** Schema version for migration support */
  version: string;
}

export interface AnalysisResult {
  projectMetadata: ProjectMetadata;
  fileCount: number;
  symbolCount: number;
  dependencyCount: number;
  durationMs: number;
  errors: AnalysisError[];
}

export interface AnalysisError {
  filePath: string;
  error: string;
  phase: 'parse' | 'analyze' | 'classify' | 'store';
}

// ============================================================================
// Constants
// ============================================================================

export const SCHEMA_VERSION = '2.1.0';
export const WORKSPACE_STORAGE_DIR = '.orchid';
export const FILES_DIR = 'files';
export const PROJECT_FILE = 'project.json';
export const GRAPH_FILE = 'graph.json';
export const MANIFEST_FILE = 'manifest.json';

/** Compact persistent JSON manifest entry for a single source file. */
export interface ManifestFileEntry {
  /** Component type */
  t: ComponentType;
  /** Short language tag */
  l: Language;
  /** Non-empty lines of code */
  loc: number;
  /** Symbol names (Class.method or top-level name) */
  s: string[];
  /** Exported names */
  e: string[];
  /** Active local import specifiers */
  d: string[];
  /** Unused local import specifiers (preserved for safe refactoring) */
  u?: string[];
  /** Optional deterministic or AI file summary */
  sum?: string;
}

/** Single compact JSON project map generated on every parse/reindex. */
export interface ProjectManifest {
  version: string;
  project: string;
  generatedAt: number;
  stats: {
    files: number;
    symbols: number;
    edges: number;
    loc: number;
  };
  /** Deterministically sorted workspace-relative file paths */
  tree: string[];
  /** Compact metadata keyed by workspace-relative path */
  files: Record<string, ManifestFileEntry>;
  /** Directed file-level IMPORTS edges [source, target] */
  edges: Array<[string, string]>;
}

/** Extension -> language mappings */
export const LANGUAGE_MAP: Record<string, Language> = {
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascriptreact',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
};

/** Supported source file extensions */
export const SUPPORTED_EXTENSIONS = Object.keys(LANGUAGE_MAP);

// ============================================================================
// Retrieval & Query Types
// ============================================================================

export interface RetrievedContext {
  id: string;
  type: 'symbol' | 'file';
  content: string;
  relevanceScore: number;
  filePath: string;
  metadata?: Record<string, unknown>;
  symbolInfo?: SymbolInfo;
  fileMeta?: FileMetadata;
}

export type QueryIntent =
  | 'CALLERS'
  | 'DEPENDENCIES'
  | 'DEPENDENTS'
  | 'USAGE'
  | 'EXPLAIN'
  | 'ERROR_VALIDATION'
  | 'MODIFICATION'
  | 'TRACE'
  | 'PROJECT_WIDE'
  | 'GENERAL';

export interface RetrievalQuery {
  rawQuery: string;
  keywords: string[];
  targetSymbols: string[];
  /** Source symbols for TRACE queries (e.g., entry point in "how does X reach Y") */
  sourceSymbols?: string[];
  targetFiles: string[];
  intent: QueryIntent;
  concepts: string[];
  maxResults?: number;
  /** Graph node IDs of explicitly resolved targets (set by HybridRetriever) */
  resolvedTargetIds?: Set<string>;
}

export interface CompressionResult {
  text: string;
  tokenCount: number;
  candidateTokenCount: number;
  filesConsidered: number;
  symbolsRetrieved: number;
  symbolsIncluded: number;
  contextLevels: { L1: number; L2: number; L3: number };
}

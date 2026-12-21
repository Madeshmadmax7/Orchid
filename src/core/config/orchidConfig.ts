// ============================================================================
// Orchid — Dynamic Configuration Schema & Defaults
// ============================================================================
// Central configuration object used across core analysis, retrieval,
// compression, and VS Code integration. Eliminates hardcoded magic numbers
// and framework-specific constants.
// ============================================================================

import { ComponentType } from '../types';

export type AiProviderMode =
  | 'auto'
  | 'vscode-lm'
  | 'openai-compatible'
  | 'anthropic'
  | 'gemini';

export type LicenseProviderMode = 'lemonsqueezy' | 'gumroad' | 'custom';

export type StorageMode = 'extension' | 'workspace';

export interface CustomComponentRule {
  pattern: string;
  type: ComponentType;
}

export interface ModelTierRule {
  pattern: string;
  tier: 'heavy' | 'medium' | 'light';
}

export interface OrchidConfig {
  storage: {
    mode: StorageMode;
    /** When true, also writes a compact `.orchid/manifest.json` inside the workspace root */
    writeManifestToWorkspace: boolean;
  };
  analysis: {
    autoReindexOnSave: boolean;
    reindexDebounceMs: number;
    batchSize: number;
    respectGitignore: boolean;
    excludeDirectories: string[];
    excludeFilePatterns: string[];
    /** Optional user-supplied calls to ignore in summaries/graphs (dynamic IDF handles common builtins automatically) */
    ignoredCalls: string[];
    /** Fraction of indexed symbols (0..1) above which an external/unresolved call is considered ubiquitous boilerplate */
    callFrequencyThreshold: number;
    /** Maximum outgoing effects shown per symbol in summaries/graphs */
    maxEffectsPerSymbol: number;
    /** Optional custom filename regex -> ComponentType rules */
    customComponentRules: CustomComponentRule[];
  };
  ai: {
    provider: AiProviderMode;
    byokBaseUrl: string;
    byokModel: string;
    semanticIndexingEnabled: boolean;
    semanticThrottleMs: number;
    semanticMaxSnippetLines: number;
    preferredModelId: string;
    preferredVendor: string;
    maxContextTokens: number;
    contextBudgetRatio: number;
    maxEditIterations: number;
    autoShowDebugOutput: boolean;
    modelTierRules: ModelTierRule[];
  };
  license: {
    provider: LicenseProviderMode;
    productId: string;
    verificationUrl: string;
  };
  retrieval: {
    maxResults: number;
    enableDynamicCooccurrence: boolean;
    customSynonyms: Record<string, string[]>;
    traceMaxDepth: number;
  };
}

export const DEFAULT_EXCLUDE_DIRECTORIES: string[] = [
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  'target',
  'vendor',
  '.vscode',
  '.idea',
  '__pycache__',
  'venv',
  '.venv',
  'env',
  '.env',
  '.cache',
  '.parcel-cache',
  '.turbo',
  '.vercel',
  '.output',
  'out',
  '.orchid',
  '.project-memory',
  '.vscode-test',
  '.nyc_output',
  'storybook-static',
  '.storybook',
  '.angular',
  '.svelte-kit',
  'tmp',
  'temp',
  '.tmp',
  '.temp',
  'logs',
];

export const DEFAULT_EXCLUDE_FILE_PATTERNS: string[] = [
  '*.min.js',
  '*.min.css',
  '*.map',
  '*.d.ts',
  '*.lock',
  '*.log',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
];

export const DEFAULT_ORCHID_CONFIG: OrchidConfig = {
  storage: {
    mode: 'extension',
    writeManifestToWorkspace: false,
  },
  analysis: {
    autoReindexOnSave: true,
    reindexDebounceMs: 1000,
    batchSize: 50,
    respectGitignore: true,
    excludeDirectories: [...DEFAULT_EXCLUDE_DIRECTORIES],
    excludeFilePatterns: [...DEFAULT_EXCLUDE_FILE_PATTERNS],
    ignoredCalls: [],
    callFrequencyThreshold: 0.45,
    maxEffectsPerSymbol: 8,
    customComponentRules: [],
  },
  ai: {
    provider: 'auto',
    byokBaseUrl: 'https://api.openai.com/v1',
    byokModel: 'gpt-4o-mini',
    semanticIndexingEnabled: false,
    semanticThrottleMs: 350,
    semanticMaxSnippetLines: 45,
    preferredModelId: '',
    preferredVendor: '',
    maxContextTokens: 8000,
    contextBudgetRatio: 0.35,
    maxEditIterations: 8,
    autoShowDebugOutput: false,
    modelTierRules: [],
  },
  license: {
    provider: 'lemonsqueezy',
    productId: '',
    verificationUrl: '',
  },
  retrieval: {
    maxResults: 50,
    enableDynamicCooccurrence: true,
    customSynonyms: {},
    traceMaxDepth: 5,
  },
};

export type PartialOrchidConfig = {
  [K in keyof OrchidConfig]?: Partial<OrchidConfig[K]>;
};

/**
 * Merges partial user or runtime overrides into a complete OrchidConfig.
 */
export function resolveOrchidConfig(overrides?: PartialOrchidConfig): OrchidConfig {
  if (!overrides) {
    return {
      storage: { ...DEFAULT_ORCHID_CONFIG.storage },
      analysis: {
        ...DEFAULT_ORCHID_CONFIG.analysis,
        excludeDirectories: [...DEFAULT_ORCHID_CONFIG.analysis.excludeDirectories],
        excludeFilePatterns: [...DEFAULT_ORCHID_CONFIG.analysis.excludeFilePatterns],
        ignoredCalls: [...DEFAULT_ORCHID_CONFIG.analysis.ignoredCalls],
        customComponentRules: [...DEFAULT_ORCHID_CONFIG.analysis.customComponentRules],
      },
      ai: {
        ...DEFAULT_ORCHID_CONFIG.ai,
        modelTierRules: [...DEFAULT_ORCHID_CONFIG.ai.modelTierRules],
      },
      license: { ...DEFAULT_ORCHID_CONFIG.license },
      retrieval: {
        ...DEFAULT_ORCHID_CONFIG.retrieval,
        customSynonyms: { ...DEFAULT_ORCHID_CONFIG.retrieval.customSynonyms },
      },
    };
  }

  return {
    storage: {
      ...DEFAULT_ORCHID_CONFIG.storage,
      ...overrides.storage,
    },
    analysis: {
      ...DEFAULT_ORCHID_CONFIG.analysis,
      ...overrides.analysis,
      excludeDirectories: overrides.analysis?.excludeDirectories
        ? [...overrides.analysis.excludeDirectories]
        : [...DEFAULT_ORCHID_CONFIG.analysis.excludeDirectories],
      excludeFilePatterns: overrides.analysis?.excludeFilePatterns
        ? [...overrides.analysis.excludeFilePatterns]
        : [...DEFAULT_ORCHID_CONFIG.analysis.excludeFilePatterns],
      ignoredCalls: overrides.analysis?.ignoredCalls
        ? [...overrides.analysis.ignoredCalls]
        : [...DEFAULT_ORCHID_CONFIG.analysis.ignoredCalls],
      customComponentRules: overrides.analysis?.customComponentRules
        ? [...overrides.analysis.customComponentRules]
        : [...DEFAULT_ORCHID_CONFIG.analysis.customComponentRules],
    },
    ai: {
      ...DEFAULT_ORCHID_CONFIG.ai,
      ...overrides.ai,
      modelTierRules: overrides.ai?.modelTierRules
        ? [...overrides.ai.modelTierRules]
        : [...DEFAULT_ORCHID_CONFIG.ai.modelTierRules],
    },
    license: {
      ...DEFAULT_ORCHID_CONFIG.license,
      ...overrides.license,
    },
    retrieval: {
      ...DEFAULT_ORCHID_CONFIG.retrieval,
      ...overrides.retrieval,
      customSynonyms: overrides.retrieval?.customSynonyms
        ? { ...overrides.retrieval.customSynonyms }
        : { ...DEFAULT_ORCHID_CONFIG.retrieval.customSynonyms },
    },
  };
}

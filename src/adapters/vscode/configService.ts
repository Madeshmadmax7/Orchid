// ============================================================================
// Orchid — VS Code Configuration Service
// ============================================================================

import * as vscode from 'vscode';
import {
  OrchidConfig,
  resolveOrchidConfig,
  CustomComponentRule,
  ModelTierRule,
  StorageMode,
  AiProviderMode,
  LicenseProviderMode,
} from '../../core/config/orchidConfig';

export class ConfigService {
  private cachedConfig: OrchidConfig;
  private readonly _onDidChange = new vscode.EventEmitter<OrchidConfig>();
  readonly onDidChange = this._onDidChange.event;

  constructor(context?: vscode.ExtensionContext) {
    this.cachedConfig = this.readFromWorkspace();

    const disposable = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('orchid')) {
        this.cachedConfig = this.readFromWorkspace();
        this._onDidChange.fire(this.cachedConfig);
      }
    });

    if (context) {
      context.subscriptions.push(disposable, this._onDidChange);
    }
  }

  getConfig(): OrchidConfig {
    return this.cachedConfig;
  }

  private readFromWorkspace(): OrchidConfig {
    const cfg = vscode.workspace.getConfiguration('orchid');

    return resolveOrchidConfig({
      storage: {
        mode: cfg.get<StorageMode>('storage.mode'),
        writeManifestToWorkspace: cfg.get<boolean>('storage.writeManifestToWorkspace'),
      },
      analysis: {
        autoReindexOnSave: cfg.get<boolean>('analysis.autoReindexOnSave'),
        reindexDebounceMs: cfg.get<number>('analysis.reindexDebounceMs'),
        batchSize: cfg.get<number>('analysis.batchSize'),
        respectGitignore: cfg.get<boolean>('analysis.respectGitignore'),
        excludeDirectories: cfg.get<string[]>('analysis.excludeDirectories'),
        excludeFilePatterns: cfg.get<string[]>('analysis.excludeFilePatterns'),
        ignoredCalls: cfg.get<string[]>('analysis.ignoredCalls'),
        callFrequencyThreshold: cfg.get<number>('analysis.callFrequencyThreshold'),
        maxEffectsPerSymbol: cfg.get<number>('analysis.maxEffectsPerSymbol'),
        customComponentRules: cfg.get<CustomComponentRule[]>('analysis.customComponentRules'),
      },
      ai: {
        provider: cfg.get<AiProviderMode>('ai.provider'),
        byokBaseUrl: cfg.get<string>('ai.byok.baseUrl'),
        byokModel: cfg.get<string>('ai.byok.model'),
        semanticIndexingEnabled: cfg.get<boolean>('ai.semanticIndexing.enabled'),
        semanticThrottleMs: cfg.get<number>('ai.semanticIndexing.throttleMs'),
        semanticMaxSnippetLines: cfg.get<number>('ai.semanticIndexing.maxSnippetLines'),
        preferredModelId: cfg.get<string>('ai.preferredModelId'),
        preferredVendor: cfg.get<string>('ai.preferredVendor'),
        maxContextTokens: cfg.get<number>('ai.maxContextTokens'),
        contextBudgetRatio: cfg.get<number>('ai.contextBudgetRatio'),
        maxEditIterations: cfg.get<number>('ai.maxEditIterations'),
        autoShowDebugOutput: cfg.get<boolean>('ai.autoShowDebugOutput'),
        modelTierRules: cfg.get<ModelTierRule[]>('ai.modelTierRules'),
      },
      license: {
        provider: cfg.get<LicenseProviderMode>('license.provider'),
        productId: cfg.get<string>('license.productId'),
        verificationUrl: cfg.get<string>('license.verificationUrl'),
      },
      retrieval: {
        maxResults: cfg.get<number>('retrieval.maxResults'),
        enableDynamicCooccurrence: cfg.get<boolean>('retrieval.enableDynamicCooccurrence'),
        customSynonyms: cfg.get<Record<string, string[]>>('retrieval.customSynonyms'),
        traceMaxDepth: cfg.get<number>('retrieval.traceMaxDepth'),
      },
    });
  }
}

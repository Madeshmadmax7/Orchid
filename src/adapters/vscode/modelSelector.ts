// ============================================================================
// Orchid — Dynamic Model Selector
// ============================================================================
// Discovers available VS Code chat language models across vendors, classifies
// tiers dynamically using configurable rules + context capacity, and computes
// an adaptive token budget for the chosen model.
// ============================================================================

import * as vscode from 'vscode';
import { QueryIntent } from '../../core/types';
import { OrchidConfig, ModelTierRule } from '../../core/config/orchidConfig';

export type ModelTier = 'heavy' | 'medium' | 'light';

interface ClassifiedModel {
  model: vscode.LanguageModelChat;
  tier: ModelTier;
  label: string;
}

export interface ModelSelectionResult {
  model: vscode.LanguageModelChat;
  tier: ModelTier;
  label: string;
  reason: string;
  effectiveContextBudget: number;
  allDiscovered: ClassifiedModel[];
}

const DEFAULT_TIER_PATTERNS: Array<{ pattern: RegExp; tier: ModelTier }> = [
  { pattern: /\b(o[1345]|gpt-5|gpt-4\.5|gpt-4o(?!-mini)|gpt-4(?!o))\b/i, tier: 'heavy' },
  { pattern: /\bclaude-(?:[4-9]|3[.-]?5?-?(?:sonnet|opus)|sonnet|opus)\b/i, tier: 'heavy' },
  { pattern: /\bgemini[-.]?(?:[2-9]|1[.-]?5)[-.]?(?:pro|ultra|hydrogen)\b/i, tier: 'heavy' },
  { pattern: /\b(?:deepseek-r1|deepseek-reasoner|qwen3-coder)\b/i, tier: 'heavy' },
  { pattern: /\b(gpt-4o-mini|gpt-4\.1-mini|gpt-3\.5|haiku|flash|mini|nano)\b/i, tier: 'medium' },
];

const NON_CHAT_BLOCKLIST: RegExp[] = [
  /embed/i,
  /\bada\b/i,
  /whisper/i,
  /dall-e/i,
  /\btts\b/i,
  /moderation/i,
  /completion(?!.*chat)/i,
];

function intentToPreferredTier(intent: QueryIntent, rawQuery: string): ModelTier {
  switch (intent) {
    case 'MODIFICATION':
    case 'TRACE':
    case 'ERROR_VALIDATION':
      return 'heavy';
    case 'EXPLAIN':
    case 'DEPENDENCIES':
    case 'DEPENDENTS':
    case 'USAGE':
      return 'medium';
    case 'CALLERS':
      return 'light';
    case 'GENERAL':
    default: {
      const codeGenKeywords =
        /\b(add|create|implement|write|build|generate|refactor|rename|delete|remove|update|change|fix|modify)\b/i;
      return codeGenKeywords.test(rawQuery) ? 'heavy' : 'light';
    }
  }
}

function compileUserRules(rules: ModelTierRule[]): Array<{ pattern: RegExp; tier: ModelTier }> {
  const compiled: Array<{ pattern: RegExp; tier: ModelTier }> = [];
  for (const r of rules) {
    try {
      compiled.push({ pattern: new RegExp(r.pattern, 'i'), tier: r.tier });
    } catch {
      // Ignore malformed user regex
    }
  }
  return compiled;
}

function classifyModel(
  model: vscode.LanguageModelChat,
  userRules: Array<{ pattern: RegExp; tier: ModelTier }>
): ModelTier {
  const identifier = `${model.family || ''} ${model.name || ''} ${model.id || ''}`;
  for (const { pattern, tier } of [...userRules, ...DEFAULT_TIER_PATTERNS]) {
    if (pattern.test(identifier)) {
      return tier;
    }
  }
  // Dynamic fallback based on advertised context capacity
  if ((model.maxInputTokens || 0) >= 64000) return 'heavy';
  if ((model.maxInputTokens || 0) >= 16000) return 'medium';
  return 'light';
}

export class ModelSelector {
  static async selectForTask(
    intent: QueryIntent,
    rawQuery: string,
    outputChannel: vscode.OutputChannel,
    aiConfig: OrchidConfig['ai']
  ): Promise<ModelSelectionResult | null> {
    const selector: vscode.LanguageModelChatSelector = aiConfig.preferredVendor
      ? { vendor: aiConfig.preferredVendor }
      : {};

    let allModels = await vscode.lm.selectChatModels(selector);
    if (allModels.length === 0 && aiConfig.preferredVendor) {
      allModels = await vscode.lm.selectChatModels({});
    }

    if (allModels.length === 0) {
      outputChannel.appendLine('[ModelSelector] No VS Code language models available.');
      return null;
    }

    const chatModels = allModels.filter((m) => {
      const identifier = `${m.family || ''} ${m.name || ''} ${m.id || ''}`;
      return !NON_CHAT_BLOCKLIST.some((p) => p.test(identifier));
    });

    const pool = chatModels.length > 0 ? chatModels : allModels;
    const userRules = compileUserRules(aiConfig.modelTierRules);

    const classified: ClassifiedModel[] = pool.map((m) => ({
      model: m,
      tier: classifyModel(m, userRules),
      label: `${m.vendor}/${m.family} (${m.name || m.id})`,
    }));

    // 1. Honor explicit user model preference if configured and present
    if (aiConfig.preferredModelId) {
      const target = aiConfig.preferredModelId.toLowerCase();
      const matched = classified.find(
        (c) =>
          c.model.id.toLowerCase() === target ||
          c.model.name?.toLowerCase() === target ||
          c.model.family?.toLowerCase() === target
      );
      if (matched) {
        return {
          model: matched.model,
          tier: matched.tier,
          label: matched.label,
          reason: `Matched user preferredModelId "${aiConfig.preferredModelId}"`,
          effectiveContextBudget: this.computeBudget(matched.model, aiConfig),
          allDiscovered: classified,
        };
      }
    }

    outputChannel.appendLine(
      `\n[ModelSelector] Discovered ${classified.length} chat model(s):`
    );
    for (const c of classified) {
      outputChannel.appendLine(
        `  • [${c.tier.toUpperCase()}] ${c.label} — maxInput: ${c.model.maxInputTokens}`
      );
    }

    const preferredTier = intentToPreferredTier(intent, rawQuery);
    const tierOrder: ModelTier[] =
      preferredTier === 'heavy'
        ? ['heavy', 'medium', 'light']
        : preferredTier === 'medium'
          ? ['medium', 'heavy', 'light']
          : ['light', 'medium', 'heavy'];

    let selected: ClassifiedModel | undefined;
    for (const tier of tierOrder) {
      const candidates = classified.filter((c) => c.tier === tier);
      if (candidates.length > 0) {
        candidates.sort(
          (a, b) => (b.model.maxInputTokens || 0) - (a.model.maxInputTokens || 0)
        );
        selected = candidates[0];
        break;
      }
    }

    if (!selected) {
      selected = classified[0];
    }

    const reason =
      selected.tier !== preferredTier
        ? `Intent "${intent}" prefers ${preferredTier} tier; selected ${selected.tier} (${selected.label}).`
        : `Intent "${intent}" → ${preferredTier} tier → ${selected.label}`;

    outputChannel.appendLine(`[ModelSelector] ${reason}`);

    return {
      model: selected.model,
      tier: selected.tier,
      label: selected.label,
      reason,
      effectiveContextBudget: this.computeBudget(selected.model, aiConfig),
      allDiscovered: classified,
    };
  }

  static computeBudget(
    model: vscode.LanguageModelChat,
    aiConfig: OrchidConfig['ai']
  ): number {
    const modelCap = model.maxInputTokens || 32000;
    const ratioBudget = Math.floor(modelCap * aiConfig.contextBudgetRatio);
    return Math.max(1000, Math.min(aiConfig.maxContextTokens, ratioBudget));
  }
}

// ============================================================================
// Orchid — Context Ranker
// ============================================================================

import { RetrievedContext, RetrievalQuery } from '../types';
import { ProjectIndex } from '../knowledge/projectIndex';

export class ContextRanker {
  constructor(private projectIndex?: ProjectIndex) {}

  rank(contexts: RetrievedContext[], query: RetrievalQuery): RetrievedContext[] {
    const bestScores = new Map<string, RetrievedContext>();
    const rawKeywordsLower = (query.keywords || []).map((k) => k.toLowerCase());
    const resolvedTargetIds = query.resolvedTargetIds ?? new Set<string>();

    for (const ctx of contexts) {
      let boostedScore = ctx.relevanceScore;

      const ctxGraphId =
        ctx.type === 'symbol' && ctx.symbolInfo
          ? `symbol:${ctx.symbolInfo.id}`
          : `file:${ctx.filePath}`;

      if (resolvedTargetIds.has(ctxGraphId)) {
        boostedScore = Math.min(1.0, boostedScore + 0.5);
        const existing = bestScores.get(ctx.id);
        if (!existing || boostedScore > existing.relevanceScore) {
          bestScores.set(ctx.id, { ...ctx, relevanceScore: boostedScore });
        }
        continue;
      }

      if (ctx.type === 'symbol' && ctx.symbolInfo) {
        const sym = ctx.symbolInfo;
        const kind = sym.kind;
        const nameLower = sym.name.toLowerCase();
        const parentLower = (sym.parentSymbol || '').toLowerCase();
        const fullNameLower = parentLower ? `${parentLower}.${nameLower}` : nameLower;

        const isBehavioralIntent = !['DEPENDENCIES', 'DEPENDENTS'].includes(query.intent);

        if (kind === 'property' && isBehavioralIntent) {
          boostedScore -= 0.3;
        }

        if (query.intent === 'CALLERS' && kind === 'class') {
          const isTarget = query.targetSymbols.some(
            (t) => t.toLowerCase() === nameLower || t.toLowerCase() === fullNameLower
          );
          if (!isTarget) {
            boostedScore -= 0.2;
          }
        }

        if (query.intent === 'ERROR_VALIDATION') {
          if (sym.throws && sym.throws.length > 0) {
            boostedScore += 0.3;
          }
          if (kind === 'class') {
            boostedScore -= 0.15;
          }
        }

        let nameMatchApplied = false;
        for (const kw of rawKeywordsLower) {
          if (kw.length >= 2 && (nameLower.includes(kw) || fullNameLower.includes(kw))) {
            boostedScore += 0.15;
            nameMatchApplied = true;
            break;
          }
        }

        if (!nameMatchApplied && ctx.filePath) {
          const fileBase =
            ctx.filePath
              .replace(/\\/g, '/')
              .split('/')
              .pop()
              ?.replace(/\.\w+$/, '')
              .toLowerCase() || '';
          for (const kw of rawKeywordsLower) {
            if (kw.length >= 2 && fileBase.includes(kw)) {
              boostedScore += 0.1;
              break;
            }
          }
        }

        if (query.intent === 'ERROR_VALIDATION' && sym.summary) {
          const summaryLower = sym.summary.toLowerCase();
          if (/fail|error|null|exception|drop|unavailable|invalid|raise/.test(summaryLower)) {
            boostedScore += 0.2;
          }
        }

        const fullContext = [
          sym.parentSymbol,
          sym.name,
          sym.summary,
          ...(sym.calls || []),
          ...(sym.throws || []),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        const matchedRawConcepts = rawKeywordsLower.filter(
          (k) => k.length >= 2 && fullContext.includes(k)
        );
        if (matchedRawConcepts.length >= 2) {
          boostedScore += matchedRawConcepts.length * 0.1;
        }

        const isTargetSeeking = ['CALLERS', 'DEPENDENCIES', 'DEPENDENTS', 'USAGE'].includes(
          query.intent
        );
        if (!isTargetSeeking) {
          boostedScore += 0.2;
        }
      }

      if (ctx.type === 'file' && this.projectIndex) {
        const fileMeta = this.projectIndex.getFile(ctx.filePath);
        if (fileMeta) {
          const activeImports = fileMeta.imports.filter((imp) => !imp.isUnused).length;
          boostedScore += Math.min(0.15, Math.log10(activeImports + 1) * 0.08);

          if (fileMeta.summary) {
            const summaryLower = fileMeta.summary.toLowerCase();
            const matchedRaw = rawKeywordsLower.filter(
              (k) => k.length >= 2 && summaryLower.includes(k)
            );
            if (matchedRaw.length >= 2) {
              boostedScore += matchedRaw.length * 0.08;
            }
          }
        }
      }

      boostedScore = Math.min(1.0, Math.max(0.0, boostedScore));

      const existing = bestScores.get(ctx.id);
      if (!existing || boostedScore > existing.relevanceScore) {
        bestScores.set(ctx.id, { ...ctx, relevanceScore: boostedScore });
      }
    }

    let result = Array.from(bestScores.values()).sort(
      (a, b) => b.relevanceScore - a.relevanceScore
    );

    if (
      (query.intent === 'DEPENDENTS' || query.intent === 'DEPENDENCIES') &&
      this.projectIndex
    ) {
      const targetFilePaths = new Set<string>();
      for (const sym of query.targetSymbols) {
        const parts = sym.includes('.') ? sym.split('.') : [sym];
        const symName = parts[parts.length - 1];
        for (const m of this.projectIndex.getSymbol(symName)) {
          targetFilePaths.add(m.filePath);
        }
      }
      if (targetFilePaths.size > 0) {
        result = result.filter((ctx) => {
          if (ctx.type !== 'file') return true;
          return !targetFilePaths.has(ctx.filePath);
        });
      }
    }

    return result.slice(0, query.maxResults || 100);
  }
}

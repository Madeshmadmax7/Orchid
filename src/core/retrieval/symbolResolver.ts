// ============================================================================
// Orchid — Symbol Resolver
// ============================================================================

import { SymbolKind } from '../types';
import { ProjectIndex, SymbolLocation } from '../knowledge/projectIndex';
import { normalizePath } from '../utils/fileUtils';

export type ResolutionConfidence =
  | 'exact-qualified'
  | 'exact-kind'
  | 'exact-name'
  | 'normalized';

export interface ResolvedTarget {
  location: SymbolLocation;
  graphNodeId: string;
  confidence: ResolutionConfidence;
}

const BEHAVIORAL_KINDS: SymbolKind[] = ['class', 'function', 'method', 'react-component'];
const PROPERTY_KINDS: SymbolKind[] = ['property', 'getter', 'setter'];

export class SymbolResolver {
  constructor(private projectIndex: ProjectIndex) {}

  resolve(rawSymbols: string[], preferBehavioral = true): ResolvedTarget[] {
    const results: ResolvedTarget[] = [];
    for (const raw of rawSymbols) {
      const resolved = this.resolveSingle(raw, preferBehavioral);
      if (resolved) {
        results.push(resolved);
      }
    }
    return results;
  }

  private resolveSingle(raw: string, preferBehavioral: boolean): ResolvedTarget | null {
    if (raw.includes('.')) {
      const parts = raw.split('.');
      for (let i = parts.length - 1; i >= 1; i--) {
        const methodName = parts[i];
        const parentName = parts[i - 1];

        const candidates = this.projectIndex.getSymbol(methodName);
        for (const loc of candidates) {
          const sym = loc.symbolInfo;
          const fileBase = normalizePath(loc.filePath)
            .split('/')
            .pop()
            ?.replace(/\.\w+$/, '') ?? '';
          if (
            sym.parentSymbol?.toLowerCase() === parentName.toLowerCase() ||
            fileBase.toLowerCase() === parentName.toLowerCase()
          ) {
            return {
              location: loc,
              graphNodeId: `symbol:${sym.id}`,
              confidence: 'exact-qualified',
            };
          }
        }
      }
    }

    const exactMatches = this.projectIndex.getSymbol(raw);
    if (exactMatches.length > 0) {
      const preferredKinds = preferBehavioral ? BEHAVIORAL_KINDS : PROPERTY_KINDS;
      for (const loc of exactMatches) {
        if (preferredKinds.includes(loc.symbolInfo.kind)) {
          return {
            location: loc,
            graphNodeId: `symbol:${loc.symbolInfo.id}`,
            confidence: 'exact-kind',
          };
        }
      }
      return {
        location: exactMatches[0],
        graphNodeId: `symbol:${exactMatches[0].symbolInfo.id}`,
        confidence: 'exact-name',
      };
    }

    const normalizedRaw = raw.toLowerCase();
    const allMatches = this.projectIndex.searchSymbols(normalizedRaw);
    const nameMatches = allMatches.filter(
      (loc) => loc.symbolInfo.name.toLowerCase() === normalizedRaw
    );

    if (nameMatches.length > 0) {
      if (preferBehavioral) {
        const behavioral = nameMatches.find((loc) =>
          BEHAVIORAL_KINDS.includes(loc.symbolInfo.kind)
        );
        if (behavioral) {
          return {
            location: behavioral,
            graphNodeId: `symbol:${behavioral.symbolInfo.id}`,
            confidence: 'normalized',
          };
        }
      }
      return {
        location: nameMatches[0],
        graphNodeId: `symbol:${nameMatches[0].symbolInfo.id}`,
        confidence: 'normalized',
      };
    }

    return null;
  }
}

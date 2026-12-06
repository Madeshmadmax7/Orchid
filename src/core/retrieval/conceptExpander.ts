// ============================================================================
// Orchid — Dynamic Concept Expander
// ============================================================================
// Replaces static domain dictionaries with:
//   1. Morphological normalization & stemming
//   2. Project-vocabulary matching (stems matched against actual project tokens)
//   3. Dynamic term co-occurrence learned from the indexed codebase
//   4. User-configurable customSynonyms overrides
// ============================================================================

import { ProjectIndex } from '../knowledge/projectIndex';
import { splitIdentifier } from '../utils/fileUtils';

export function stemToken(word: string): string {
  const w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ation') && w.length > 6) return w.slice(0, -5);
  if (w.endsWith('tion') && w.length > 5) return w.slice(0, -4) + 't';
  if (w.endsWith('ment') && w.length > 5) return w.slice(0, -4);
  if (w.endsWith('ness') && w.length > 5) return w.slice(0, -4);
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ied') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('es') && !w.endsWith('ss') && !w.endsWith('ces') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length > 3) return w.slice(0, -1);
  return w;
}

export class ConceptExpander {
  private stemToProjectTokens: Map<string, Set<string>> = new Map();
  private cooccurrence: Map<string, Map<string, number>> = new Map();
  private indexedFileCount = -1;
  private indexedSymbolCount = -1;

  constructor(
    private projectIndex?: ProjectIndex,
    private customSynonyms: Record<string, string[]> = {},
    private enableDynamicCooccurrence: boolean = true
  ) {}

  private ensureBuilt(): void {
    if (!this.projectIndex) return;
    if (
      this.indexedFileCount === this.projectIndex.totalFiles &&
      this.indexedSymbolCount === this.projectIndex.totalSymbols
    ) {
      return;
    }

    this.stemToProjectTokens.clear();
    this.cooccurrence.clear();

    for (const file of this.projectIndex.getAllFiles()) {
      const fileTokens = new Set<string>(splitIdentifier(file.filePath));
      if (file.summary) {
        for (const t of splitIdentifier(file.summary)) {
          if (t.length >= 2) fileTokens.add(t);
        }
      }
      this.registerVocabulary(fileTokens);

      for (const sym of file.symbols) {
        const nameTokens = new Set<string>(splitIdentifier(sym.name));
        const symTokens = new Set<string>([
          ...nameTokens,
          ...(sym.parentSymbol ? splitIdentifier(sym.parentSymbol) : []),
          ...(sym.summary ? splitIdentifier(sym.summary) : []),
          ...(sym.throws ? sym.throws.flatMap((t) => splitIdentifier(t)) : []),
        ]);
        this.registerVocabulary(symTokens);

        if (this.enableDynamicCooccurrence && symTokens.size > 1 && symTokens.size <= 25) {
          const arr = Array.from(symTokens).filter((t) => t.length >= 3);
          for (let i = 0; i < arr.length; i++) {
            for (let j = i + 1; j < arr.length; j++) {
              // Weight pairs anchored in the symbol's own identifier higher than incidental prose pairs
              const weight = nameTokens.has(arr[i]) || nameTokens.has(arr[j]) ? 2 : 1;
              this.addCooccurrence(arr[i], arr[j], weight);
              this.addCooccurrence(arr[j], arr[i], weight);
            }
          }
        }
      }
    }

    this.indexedFileCount = this.projectIndex.totalFiles;
    this.indexedSymbolCount = this.projectIndex.totalSymbols;
  }

  private registerVocabulary(tokens: Set<string>): void {
    for (const tok of tokens) {
      if (tok.length < 2) continue;
      const stem = stemToken(tok);
      if (!this.stemToProjectTokens.has(stem)) {
        this.stemToProjectTokens.set(stem, new Set());
      }
      this.stemToProjectTokens.get(stem)!.add(tok);
    }
  }

  private addCooccurrence(a: string, b: string, weight: number = 1): void {
    if (a === b) return;
    if (!this.cooccurrence.has(a)) {
      this.cooccurrence.set(a, new Map());
    }
    const map = this.cooccurrence.get(a)!;
    map.set(b, (map.get(b) ?? 0) + weight);
  }

  /**
   * Expands raw keywords dynamically using project vocabulary stems,
   * learned project co-occurrence, and optional user customSynonyms.
   */
  expand(keywords: string[]): string[] {
    this.ensureBuilt();
    const concepts = new Set<string>();

    for (const kw of keywords) {
      const lower = kw.toLowerCase();
      if (!lower) continue;
      concepts.add(lower);

      const stem = stemToken(lower);
      if (stem.length >= 3) {
        concepts.add(stem);
      }

      // Match against project vocabulary sharing the same stem or strong prefix
      const stemMatches = this.stemToProjectTokens.get(stem);
      if (stemMatches) {
        for (const m of stemMatches) {
          concepts.add(m);
        }
      }

      if (lower.length >= 4) {
        for (const [projStem, variants] of this.stemToProjectTokens.entries()) {
          if (
            projStem.length >= 4 &&
            (projStem.startsWith(lower) || lower.startsWith(projStem))
          ) {
            for (const v of variants) {
              concepts.add(v);
            }
          }
        }
      }

      // User-configured synonyms
      if (this.customSynonyms[lower]) {
        for (const syn of this.customSynonyms[lower]) {
          concepts.add(syn.toLowerCase());
        }
      }
      for (const [key, syns] of Object.entries(this.customSynonyms)) {
        if (syns.some((s) => s.toLowerCase() === lower)) {
          concepts.add(key.toLowerCase());
          for (const sib of syns) {
            concepts.add(sib.toLowerCase());
          }
        }
      }

      // Top co-occurring terms learned from this specific project
      if (this.enableDynamicCooccurrence) {
        const neighbors = this.cooccurrence.get(lower);
        if (neighbors) {
          const topNeighbors = Array.from(neighbors.entries())
            .filter(([, count]) => count >= 2)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3);
          for (const [term] of topNeighbors) {
            concepts.add(term);
          }
        }
      }
    }

    return Array.from(concepts);
  }
}

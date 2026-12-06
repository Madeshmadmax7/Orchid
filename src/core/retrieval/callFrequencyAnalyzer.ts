// ============================================================================
// Orchid — Dynamic Call Frequency Analyzer
// ============================================================================
// Replaces hardcoded framework noise sets (e.g. React useState/console.log)
// with project-derived call specificity:
//   1. Calls resolving to local project symbols or local imports are ALWAYS kept.
//   2. User-configured `ignoredCalls` are respected.
//   3. Unresolved/external calls whose document frequency across symbols
//      exceeds `callFrequencyThreshold` are dynamically filtered as boilerplate.
// ============================================================================

import { FileMetadata } from '../types';
import { ProjectIndex } from '../knowledge/projectIndex';
import { CallFilter } from '../analyzer/componentSummarizer';

export class CallFrequencyAnalyzer implements CallFilter {
  private callDocFreq: Map<string, number> = new Map();
  private totalCallableSymbols = 0;
  private localExportedRoots: Set<string> = new Set();
  private ignoredCalls: Set<string>;
  public readonly maxEffects: number;

  constructor(
    private projectIndex?: ProjectIndex,
    private frequencyThreshold: number = 0.45,
    ignoredCalls: string[] = [],
    maxEffects: number = 8
  ) {
    this.ignoredCalls = new Set(ignoredCalls);
    this.maxEffects = maxEffects;
    this.recompute();
  }

  recompute(): void {
    this.callDocFreq.clear();
    this.localExportedRoots.clear();
    this.totalCallableSymbols = 0;

    if (!this.projectIndex) {
      return;
    }

    for (const file of this.projectIndex.getAllFiles()) {
      for (const sym of file.symbols) {
        if (!sym.parentSymbol) {
          this.localExportedRoots.add(sym.name);
        }
        if (sym.calls && sym.calls.length > 0) {
          this.totalCallableSymbols++;
          const uniqueCalls = new Set(sym.calls);
          for (const c of uniqueCalls) {
            this.callDocFreq.set(c, (this.callDocFreq.get(c) ?? 0) + 1);
          }
        }
      }
    }
  }

  shouldKeepCall(call: string, fileMeta?: FileMetadata): boolean {
    if (!call) {
      return false;
    }

    if (this.ignoredCalls.has(call)) {
      return false;
    }

    // 1. Instance method calls (`this.*` / `self.*`) are always local architecture
    if (call.startsWith('this.') || call.startsWith('self.')) {
      return true;
    }

    const rootIdent = call.split('.')[0];

    // 2. Calls matching a symbol defined in the project are always architectural signal
    if (
      this.localExportedRoots.has(call) ||
      this.localExportedRoots.has(rootIdent) ||
      (this.projectIndex &&
        (this.projectIndex.getSymbol(call).length > 0 ||
          this.projectIndex.getSymbol(rootIdent).length > 0))
    ) {
      return true;
    }

    // 3. Calls imported from a local workspace file are architectural signal
    if (fileMeta) {
      const isFromLocalImport = fileMeta.imports.some(
        (imp) =>
          imp.isLocal &&
          (imp.specifiers.includes(rootIdent) || imp.defaultOrNamespaceName === rootIdent)
      );
      if (isFromLocalImport) {
        return true;
      }
    }

    // 4. Dynamic frequency check on external / runtime calls when enough symbols exist
    if (this.totalCallableSymbols >= 6) {
      const df = this.callDocFreq.get(call) ?? 0;
      const ratio = df / this.totalCallableSymbols;
      if (ratio >= this.frequencyThreshold) {
        return false;
      }
    }

    return true;
  }
}

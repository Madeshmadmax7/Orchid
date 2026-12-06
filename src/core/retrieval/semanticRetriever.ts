// ============================================================================
// Orchid — Local BM25 Semantic Retriever
// ============================================================================
// Zero-dependency BM25 + identifier-aware retriever built dynamically over
// the ProjectIndex. Replaces the previous empty stub.
// ============================================================================

import { RetrievalQuery, RetrievedContext } from '../types';
import { ProjectIndex } from '../knowledge/projectIndex';
import { generateFileSummary, generateSymbolSummary } from '../analyzer/componentSummarizer';
import { splitIdentifier } from '../utils/fileUtils';
import { stemToken } from './conceptExpander';

interface IndexedDocument {
  id: string;
  type: 'symbol' | 'file';
  filePath: string;
  termFreqs: Map<string, number>;
  length: number;
  contextTemplate: Omit<RetrievedContext, 'relevanceScore'>;
}

export class SemanticRetriever {
  private docs: IndexedDocument[] = [];
  private docFreqs: Map<string, number> = new Map();
  private avgDocLength = 1;
  private cachedFileCount = -1;
  private cachedSymbolCount = -1;

  constructor(private projectIndex?: ProjectIndex) {}

  setProjectIndex(index: ProjectIndex): void {
    this.projectIndex = index;
    this.cachedFileCount = -1;
  }

  private ensureIndex(): void {
    if (!this.projectIndex) return;
    if (
      this.cachedFileCount === this.projectIndex.totalFiles &&
      this.cachedSymbolCount === this.projectIndex.totalSymbols
    ) {
      return;
    }

    this.docs = [];
    this.docFreqs.clear();
    let totalLen = 0;

    const addWeightedTerms = (
      tf: Map<string, number>,
      rawText: string | undefined,
      weight: number
    ): number => {
      if (!rawText) return 0;
      let added = 0;
      const tokens = splitIdentifier(rawText);
      for (const tok of tokens) {
        if (tok.length < 2) continue;
        const stemmed = stemToken(tok);
        tf.set(tok, (tf.get(tok) ?? 0) + weight);
        if (stemmed !== tok) {
          tf.set(stemmed, (tf.get(stemmed) ?? 0) + weight * 0.6);
        }
        added += weight;
      }
      return added;
    };

    for (const file of this.projectIndex.getAllFiles()) {
      // Index file document
      const fileTf = new Map<string, number>();
      let fileLen = 0;
      fileLen += addWeightedTerms(fileTf, file.filePath, 2.0);
      fileLen += addWeightedTerms(fileTf, file.fileType, 1.5);
      fileLen += addWeightedTerms(fileTf, file.summary, 2.0);
      for (const exp of file.exports) {
        fileLen += addWeightedTerms(fileTf, exp.name, 1.5);
      }

      if (fileLen > 0) {
        this.docs.push({
          id: `file:${file.filePath}`,
          type: 'file',
          filePath: file.filePath,
          termFreqs: fileTf,
          length: fileLen,
          contextTemplate: {
            id: `file:${file.filePath}`,
            type: 'file',
            content: generateFileSummary(file),
            filePath: file.filePath,
            metadata: { fileType: file.fileType, source: 'bm25' },
            fileMeta: file,
          },
        });
        totalLen += fileLen;
        for (const term of fileTf.keys()) {
          this.docFreqs.set(term, (this.docFreqs.get(term) ?? 0) + 1);
        }
      }

      // Index symbol documents
      for (const sym of file.symbols) {
        const symTf = new Map<string, number>();
        let symLen = 0;
        symLen += addWeightedTerms(symTf, sym.name, 3.0);
        symLen += addWeightedTerms(symTf, sym.parentSymbol, 1.5);
        symLen += addWeightedTerms(symTf, sym.summary, 2.5);
        symLen += addWeightedTerms(symTf, file.filePath, 1.0);
        for (const call of sym.calls ?? []) {
          symLen += addWeightedTerms(symTf, call, 1.2);
        }
        for (const thr of sym.throws ?? []) {
          symLen += addWeightedTerms(symTf, thr, 2.0);
        }

        if (symLen > 0) {
          this.docs.push({
            id: `symbol:${sym.id}`,
            type: 'symbol',
            filePath: file.filePath,
            termFreqs: symTf,
            length: symLen,
            contextTemplate: {
              id: `symbol:${sym.id}`,
              type: 'symbol',
              content: generateSymbolSummary(sym, file.symbols, file),
              filePath: file.filePath,
              metadata: { kind: sym.kind, source: 'bm25' },
              symbolInfo: sym,
              fileMeta: file,
            },
          });
          totalLen += symLen;
          for (const term of symTf.keys()) {
            this.docFreqs.set(term, (this.docFreqs.get(term) ?? 0) + 1);
          }
        }
      }
    }

    this.avgDocLength = this.docs.length > 0 ? totalLen / this.docs.length : 1;
    this.cachedFileCount = this.projectIndex.totalFiles;
    this.cachedSymbolCount = this.projectIndex.totalSymbols;
  }

  retrieve(query: RetrievalQuery): RetrievedContext[] {
    if (!this.projectIndex || this.projectIndex.totalFiles === 0) {
      return [];
    }

    this.ensureIndex();
    if (this.docs.length === 0) {
      return [];
    }

    const rawTerms = [
      ...query.targetSymbols.flatMap((s) => splitIdentifier(s)),
      ...query.keywords.flatMap((k) => splitIdentifier(k)),
      ...query.concepts.flatMap((c) => splitIdentifier(c)),
    ];

    const queryTerms = Array.from(
      new Set(
        rawTerms.flatMap((t) => (t.length >= 2 ? [t, stemToken(t)] : []))
      )
    );

    if (queryTerms.length === 0) {
      return [];
    }

    const k1 = 1.5;
    const b = 0.75;
    const N = this.docs.length;
    const scored: Array<{ doc: IndexedDocument; score: number }> = [];

    const skipFiles =
      query.intent === 'DEPENDENTS' || query.intent === 'DEPENDENCIES';

    for (const doc of this.docs) {
      if (skipFiles && doc.type === 'file') {
        continue;
      }

      let bm25 = 0;
      for (const term of queryTerms) {
        const tf = doc.termFreqs.get(term) ?? 0;
        if (tf === 0) continue;

        const df = this.docFreqs.get(term) ?? 1;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        const denom = tf + k1 * (1 - b + (b * doc.length) / this.avgDocLength);
        bm25 += idf * ((tf * (k1 + 1)) / denom);
      }

      if (bm25 > 0) {
        scored.push({ doc, score: bm25 });
      }
    }

    if (scored.length === 0) {
      return [];
    }

    scored.sort((a, bScore) => bScore.score - a.score);
    const maxScore = scored[0].score;
    const limit = Math.min(30, query.maxResults ?? 30);

    return scored.slice(0, limit).map(({ doc, score }) => ({
      ...doc.contextTemplate,
      // Normalize BM25 into [0.15, 0.85] so exact symbol/graph matches keep top priority
      relevanceScore: Math.min(0.85, Math.max(0.15, (score / maxScore) * 0.85)),
    }));
  }
}

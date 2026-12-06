// ============================================================================
// Orchid — Symbol Retriever
// ============================================================================

import { ProjectIndex } from '../knowledge/projectIndex';
import { RetrievalQuery, RetrievedContext } from '../types';
import { generateSymbolSummary } from '../analyzer/componentSummarizer';
import { stemToken } from './conceptExpander';
import { splitIdentifier } from '../utils/fileUtils';

function tokenizeAndStem(text: string): Set<string> {
  const normalized = new Set<string>();
  for (const w of splitIdentifier(text)) {
    if (w) normalized.add(stemToken(w));
  }
  return normalized;
}

export class SymbolRetriever {
  constructor(public readonly projectIndex: ProjectIndex) {}

  retrieve(query: RetrievalQuery): RetrievedContext[] {
    const contexts: RetrievedContext[] = [];
    const seen = new Set<string>();

    // 1. Direct target symbol matches
    for (const targetSymbol of query.targetSymbols) {
      const lookupName = targetSymbol.includes('.')
        ? targetSymbol.split('.').pop()!
        : targetSymbol;
      const matches = this.projectIndex.getSymbol(lookupName);

      for (const match of matches) {
        const id = `symbol:${match.symbolInfo.id}`;
        if (!seen.has(id)) {
          seen.add(id);
          const fileMeta = this.projectIndex.getFile(match.filePath);
          contexts.push({
            id,
            type: 'symbol',
            content: fileMeta
              ? generateSymbolSummary(match.symbolInfo, fileMeta.symbols, fileMeta)
              : match.symbolInfo.name,
            relevanceScore: 1.0,
            filePath: match.filePath,
            metadata: { kind: match.symbolInfo.kind },
            symbolInfo: match.symbolInfo,
            fileMeta,
          });
        }
      }
    }

    // 2. Explicit target file matches
    for (const targetFile of query.targetFiles) {
      for (const filePath of this.projectIndex.getAllFilePaths()) {
        if (filePath.toLowerCase().endsWith(targetFile.toLowerCase())) {
          const fileMeta = this.projectIndex.getFile(filePath);
          if (fileMeta) {
            const id = `file:${filePath}`;
            if (!seen.has(id)) {
              seen.add(id);
              contexts.push({
                id,
                type: 'file',
                content: fileMeta.summary ?? filePath,
                relevanceScore: 1.0,
                filePath,
                metadata: { fileType: fileMeta.fileType },
                fileMeta,
              });
            }
          }
        }
      }
    }

    // 3. Concept & lexical matches across indexed files/symbols
    const conceptContexts = new Map<string, RetrievedContext>();
    const allFiles = this.projectIndex.getAllFiles();
    const skipFileLexical =
      query.intent === 'DEPENDENTS' || query.intent === 'DEPENDENCIES';

    for (const concept of query.concepts) {
      const lowerKeyword = concept.toLowerCase();
      const normKeyword = stemToken(lowerKeyword);

      for (const file of allFiles) {
        if (!skipFileLexical && file.summary) {
          const fileSummaryLower = file.summary.toLowerCase();
          let fileScore = 0;
          if (fileSummaryLower.includes(lowerKeyword)) {
            fileScore = 0.7;
          } else {
            const contextTokens = tokenizeAndStem(fileSummaryLower);
            for (const token of contextTokens) {
              if (token === normKeyword || (normKeyword.length >= 4 && token.includes(normKeyword))) {
                fileScore = 0.5;
                break;
              }
            }
          }

          if (fileScore > 0) {
            const id = `file:${file.filePath}`;
            const existing = conceptContexts.get(id);
            if (existing) {
              existing.relevanceScore = Math.min(1.0, existing.relevanceScore + fileScore * 0.4);
            } else {
              conceptContexts.set(id, {
                id,
                type: 'file',
                content: `File: ${file.filePath}\nPurpose: ${file.summary}`,
                relevanceScore: fileScore,
                filePath: file.filePath,
                metadata: { fileType: file.fileType },
                fileMeta: file,
              });
            }
          }
        }

        for (const symbol of file.symbols) {
          const fullContext = [
            symbol.name,
            symbol.summary,
            ...(symbol.calls ?? []),
            ...(symbol.throws ?? []),
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();

          let score = 0;
          if (fullContext.includes(lowerKeyword)) {
            score = 0.6;
          } else {
            const contextTokens = tokenizeAndStem(fullContext);
            for (const token of contextTokens) {
              if (token === normKeyword || (normKeyword.length >= 4 && token.includes(normKeyword))) {
                score = 0.4;
                break;
              }
            }
          }

          if (score > 0) {
            const id = `symbol:${symbol.id}`;
            const existing = conceptContexts.get(id);
            if (existing) {
              existing.relevanceScore = Math.min(1.0, existing.relevanceScore + score * 0.4);
            } else {
              conceptContexts.set(id, {
                id,
                type: 'symbol',
                content: generateSymbolSummary(symbol, file.symbols, file),
                relevanceScore: score,
                filePath: file.filePath,
                metadata: { kind: symbol.kind },
                symbolInfo: symbol,
                fileMeta: file,
              });
            }
          }
        }
      }
    }

    for (const ctx of conceptContexts.values()) {
      if (!seen.has(ctx.id)) {
        seen.add(ctx.id);
        contexts.push(ctx);
      }
    }

    return contexts;
  }
}

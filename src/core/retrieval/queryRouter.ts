// ============================================================================
// Orchid — Query Router
// ============================================================================
// Parses natural-language developer queries into structured RetrievalQuery
// objects across TS/JS/Python (PascalCase, camelCase, snake_case, paths).
// ============================================================================

import { RetrievalQuery, QueryIntent, SUPPORTED_EXTENSIONS } from '../types';
import { ConceptExpander } from './conceptExpander';
import { ProjectIndex } from '../knowledge/projectIndex';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'could',
  'do', 'does', 'for', 'from', 'how', 'i', 'in', 'into', 'is', 'it',
  'me', 'my', 'of', 'on', 'or', 'our', 'please', 'should', 'show',
  'that', 'the', 'their', 'them', 'there', 'these', 'this', 'to',
  'us', 'was', 'we', 'what', 'when', 'where', 'which', 'who', 'why',
  'will', 'with', 'would', 'you', 'your',
]);

const EXTRA_FILE_EXTENSIONS = ['.json', '.md', '.yaml', '.yml', '.toml', '.css', '.scss', '.html'];

function buildFileRegex(): RegExp {
  const allExts = [...SUPPORTED_EXTENSIONS, ...EXTRA_FILE_EXTENSIONS]
    .map((e) => e.replace(/^\./, ''))
    .join('|');
  return new RegExp(`[\\w./-]+\\.(${allExts})$`, 'i');
}

export class QueryRouter {
  private conceptExpander: ConceptExpander;
  private fileRegex: RegExp;

  constructor(
    private projectIndex?: ProjectIndex,
    customSynonyms: Record<string, string[]> = {},
    enableDynamicCooccurrence: boolean = true
  ) {
    this.conceptExpander = new ConceptExpander(
      projectIndex,
      customSynonyms,
      enableDynamicCooccurrence
    );
    this.fileRegex = buildFileRegex();
  }

  parseQuery(rawQuery: string): RetrievalQuery {
    const tokens = rawQuery.split(/\s+/);

    const keywords: string[] = [];
    const targetSymbols: string[] = [];
    const targetFiles: string[] = [];
    let sourceSymbols: string[] | undefined;

    // Supports PascalCase, camelCase, snake_case, and dotted access (Class.method, module.fn)
    const camelOrPascalRegex =
      /^[A-Z][a-zA-Z0-9]+(\.[a-zA-Z0-9_]+)*$|^[a-z]+[A-Z][a-zA-Z0-9]*(\.[a-zA-Z0-9_]+)*$/;
    const snakeOrDottedIdentRegex =
      /^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)+$|^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

    for (const token of tokens) {
      const cleanToken = token.replace(/^[^a-zA-Z0-9_./-]+|[^a-zA-Z0-9_./-]+$/g, '');
      if (!cleanToken) continue;

      if (this.fileRegex.test(cleanToken)) {
        targetFiles.push(cleanToken);
        continue;
      }

      const lower = cleanToken.toLowerCase();

      // Check if token is a known symbol in the index (handles PascalCase, camelCase, AND Python snake_case)
      const existsInProject = Boolean(
        this.projectIndex &&
          (this.projectIndex.getSymbol(cleanToken).length > 0 ||
            (cleanToken.includes('.') &&
              this.projectIndex.getSymbol(cleanToken.split('.').pop()!).length > 0))
      );

      if (camelOrPascalRegex.test(cleanToken)) {
        const hasInternalCaps = /[A-Z]/.test(cleanToken.slice(1));
        if (hasInternalCaps || existsInProject) {
          targetSymbols.push(cleanToken);
        } else if (!STOP_WORDS.has(lower) && lower.length >= 2) {
          keywords.push(lower);
        }
      } else if (snakeOrDottedIdentRegex.test(cleanToken)) {
        if (existsInProject || cleanToken.includes('_')) {
          targetSymbols.push(cleanToken);
        }
        if (!STOP_WORDS.has(lower) && lower.length >= 2) {
          keywords.push(lower);
        }
      } else if (existsInProject) {
        targetSymbols.push(cleanToken);
      } else if (!STOP_WORDS.has(lower) && lower.length >= 2) {
        keywords.push(lower);
      }
    }

    const { intent, sourceSymbols: traceSrc, targetSymbols: traceTgt } =
      this.detectIntentWithTrace(rawQuery, targetSymbols, targetFiles);

    if (intent === 'TRACE' && traceSrc && traceTgt) {
      sourceSymbols = traceSrc;
      for (const t of traceTgt) {
        if (!targetSymbols.includes(t)) {
          targetSymbols.push(t);
        }
      }
    }

    const concepts = this.conceptExpander.expand(keywords);

    return {
      rawQuery,
      keywords,
      targetSymbols,
      sourceSymbols,
      targetFiles,
      intent,
      concepts,
      maxResults: 100,
    };
  }

  private detectIntentWithTrace(
    query: string,
    extractedSymbols: string[],
    extractedFiles: string[] = []
  ): {
    intent: QueryIntent;
    sourceSymbols?: string[];
    targetSymbols?: string[];
  } {
    const lower = query.toLowerCase();
    const hasExplicitTarget = extractedSymbols.length > 0 || extractedFiles.length > 0;

    // Broad repo-wide structural / reorganization / overview requests
    if (
      !hasExplicitTarget &&
      /\b(reorganiz\w*|restructur\w*|split\b.*\bfolders?|separate\b.*\bfolders?|move\b.*\bfolders?|folder structure|directory structure|project structure|file layout|codebase overview|project overview|entire (?:project|repo|repository|codebase)|whole (?:project|repo|repository|codebase)|all files)\b/.test(
        lower
      )
    ) {
      return { intent: 'PROJECT_WIDE' };
    }

    if (/(who|where).*calls|called by|where is.*called/.test(lower)) {
      return { intent: 'CALLERS' };
    }
    if (/(what|which|who).*does.*depend on|dependencies of/.test(lower)) {
      return { intent: 'DEPENDENCIES' };
    }
    if (/(what|which|who).*(depend|depends) on|who uses/.test(lower)) {
      return { intent: 'DEPENDENTS' };
    }
    if (/where is.*used|usage of/.test(lower)) {
      return { intent: 'USAGE' };
    }

    const traceMatch = lower.match(
      /how does.*?(reach|call|get to|connect to|go through|flow to|lead to)\s+(?:the\s+)?(.+?)(?:\?|$)/i
    );
    if (traceMatch) {
      const afterHowDoes = query.match(/how does\s+([A-Za-z_][a-zA-Z0-9_.]+)/i);
      const src = afterHowDoes ? [afterHowDoes[1]] : extractedSymbols.slice(0, 1);
      const destPhrase = traceMatch[2].trim();
      const destSymbol = destPhrase.match(/([A-Z][a-zA-Z0-9_.]+|[a-z_]+\.[a-zA-Z_]+|[a-z]+_[a-z_]+)/)?.[1];
      const tgt = destSymbol ? [destSymbol] : extractedSymbols.slice(1);
      return { intent: 'TRACE', sourceSymbols: src, targetSymbols: tgt };
    }

    if (/how does.*work|explain.*behavior|what is.*doing/.test(lower)) {
      return { intent: 'EXPLAIN' };
    }
    if (
      /\b(add|create|implement|write|build|generate|refactor|rename|delete|remove|move|update|change|fix|modify)\b/.test(
        lower
      )
    ) {
      return { intent: 'MODIFICATION' };
    }
    if (
      /(what happens when|why could|what if).*fail|throws|raises|missing|error|validation|catch|exception/.test(
        lower
      )
    ) {
      return { intent: 'ERROR_VALIDATION' };
    }

    return { intent: 'GENERAL' };
  }
}

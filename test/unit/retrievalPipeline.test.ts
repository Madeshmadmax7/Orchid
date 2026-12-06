import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { ProjectIndex } from '../../src/core/knowledge/projectIndex';
import { analyzeFile } from '../../src/core/analyzer/fileAnalyzer';
import { buildGraph } from '../../src/core/graph/graphBuilder';
import { QueryRouter } from '../../src/core/retrieval/queryRouter';
import { SymbolRetriever } from '../../src/core/retrieval/symbolRetriever';
import { GraphRetriever } from '../../src/core/retrieval/graphRetriever';
import { SemanticRetriever } from '../../src/core/retrieval/semanticRetriever';
import { HybridRetriever } from '../../src/core/retrieval/hybridRetriever';
import { ContextRanker } from '../../src/core/retrieval/contextRanker';
import { ContextCompressor } from '../../src/core/retrieval/contextCompressor';
import { CallFrequencyAnalyzer } from '../../src/core/retrieval/callFrequencyAnalyzer';
import { detectLanguage, isSupportedFile } from '../../src/core/utils/languageDetector';
import { FileMetadata } from '../../src/core/types';

function buildFixturePipeline(fixtureDir: string) {
  const index = new ProjectIndex();
  const metas: FileMetadata[] = [];

  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (isSupportedFile(full)) {
        const rel = path.relative(fixtureDir, full).replace(/\\/g, '/');
        const content = fs.readFileSync(full, 'utf8');
        const meta = analyzeFile(rel, content, detectLanguage(full));
        index.addFile(meta);
        metas.push(meta);
      }
    }
  };
  walk(fixtureDir);

  const graph = buildGraph(metas);
  const callFilter = new CallFrequencyAnalyzer(index);
  const router = new QueryRouter(index);
  const hybrid = new HybridRetriever(
    new SymbolRetriever(index),
    new GraphRetriever(graph, index),
    new SemanticRetriever(index),
    index
  );
  const ranker = new ContextRanker(index);
  const compressor = new ContextCompressor(callFilter);

  return { index, graph, router, hybrid, ranker, compressor };
}

suite('End-to-End Retrieval Pipeline (TS & Python Fixtures)', () => {
  test('TS app fixture retrieves callers, dependencies, traces, and respects token budget', () => {
    const tsFixture = path.resolve(__dirname, '../../../test/fixtures/ts-app');
    const { router, hybrid, ranker, compressor } = buildFixturePipeline(tsFixture);

    const checkTopMatch = (q: string, expectedFragment: string) => {
      const parsed = router.parseQuery(q);
      const ranked = ranker.rank(hybrid.retrieve(parsed), parsed);
      const compressed = compressor.compress(ranked, 5000, parsed.intent);
      assert.ok(
        compressed.text.includes(expectedFragment),
        `Query "${q}" expected "${expectedFragment}" in:\n${compressed.text}`
      );
    };

    checkTopMatch('Who calls PaymentService.verifyPayment?', 'handleRequest');
    checkTopMatch('What does PaymentService depend on?', 'db.ts');
    checkTopMatch('Which files depend on OrderService?', 'order.controller.ts');
    checkTopMatch('How does UserController reach UserService.findUser?', 'findUser');
    checkTopMatch('Why could this database query fail?', 'query');
    checkTopMatch('Which service sends notifications?', 'NotificationService');

    // Hard budget enforcement
    const parsedBudget = router.parseQuery('database payment refund auth');
    const rankedBudget = ranker.rank(hybrid.retrieve(parsedBudget), parsedBudget);
    for (const limit of [100, 500, 1500]) {
      const res = compressor.compress(rankedBudget, limit, parsedBudget.intent);
      assert.ok(
        res.tokenCount <= limit * 1.1,
        `Expected tokenCount (${res.tokenCount}) near/below limit (${limit})`
      );
    }
  });

  test('Python app fixture retrieves PascalCase models, snake_case functions, and blocks nonexistent targets', () => {
    const pyFixture = path.resolve(__dirname, '../../../test/fixtures/python-app');
    const { router, hybrid, ranker, compressor } = buildFixturePipeline(pyFixture);

    // PascalCase target
    const q1 = router.parseQuery('explain VoiceRequest');
    assert.ok(q1.targetSymbols.includes('VoiceRequest'));
    const r1 = ranker.rank(hybrid.retrieve(q1), q1);
    const c1 = compressor.compress(r1, 4000, q1.intent);
    assert.ok(c1.text.includes('VoiceRequest'));
    assert.ok(/\(L\d+-\d+\)/.test(c1.text));

    // snake_case Python function target
    const q2 = router.parseQuery('explain chat_endpoint');
    assert.ok(q2.targetSymbols.includes('chat_endpoint'));
    const r2 = ranker.rank(hybrid.retrieve(q2), q2);
    const c2 = compressor.compress(r2, 4000, q2.intent);
    assert.ok(c2.text.includes('chat_endpoint'));

    // Broad fallback works when no explicit target is specified
    const q3 = router.parseQuery('explain how backend works');
    const r3 = ranker.rank(hybrid.retrieve(q3), q3);
    assert.ok(r3.length > 0);

    // Nonexistent explicit target does NOT falsely trigger broad fallback
    const q4 = router.parseQuery('explain nonexistentFunction');
    const r4 = ranker.rank(hybrid.retrieve(q4), q4);
    const c4 = compressor.compress(r4, 4000, q4.intent);
    assert.strictEqual(c4.symbolsIncluded, 0);
  });
});

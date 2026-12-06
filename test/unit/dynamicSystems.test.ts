import * as assert from 'assert';
import { ProjectIndex } from '../../src/core/knowledge/projectIndex';
import { analyzeFile } from '../../src/core/analyzer/fileAnalyzer';
import { CallFrequencyAnalyzer } from '../../src/core/retrieval/callFrequencyAnalyzer';
import { ConceptExpander } from '../../src/core/retrieval/conceptExpander';
import { SemanticRetriever } from '../../src/core/retrieval/semanticRetriever';
import { QueryRouter } from '../../src/core/retrieval/queryRouter';
import { parseIgnoreFile, mergeIgnoreRules, shouldIgnore } from '../../src/core/utils/ignorePatterns';
import { resolveOrchidConfig } from '../../src/core/config/orchidConfig';

suite('Dynamic Product Architecture (Zero Hardcoding)', () => {
  test('CallFrequencyAnalyzer dynamically preserves local calls and filters ubiquitous external boilerplate', () => {
    const index = new ProjectIndex();
    // Create 6 components calling a local method and an external ubiquitous helper
    for (let i = 1; i <= 6; i++) {
      const code = `
        import { domainHelper } from './domainHelper';
        export function handler${i}() {
          telemetryLog('start');
          return domainHelper(${i});
        }
      `;
      index.addFile(analyzeFile(`src/handler${i}.ts`, code, 'typescript'));
    }
    index.addFile(
      analyzeFile('src/domainHelper.ts', `export function domainHelper(n: number) { return n; }`, 'typescript')
    );

    const analyzer = new CallFrequencyAnalyzer(index, 0.5);
    const handler1File = index.getFile('src/handler1.ts')!;

    // Local imported call is always kept
    assert.strictEqual(analyzer.shouldKeepCall('domainHelper', handler1File), true);
    // Unresolved external call used across >= 50% of callable symbols is dynamically filtered
    assert.strictEqual(analyzer.shouldKeepCall('telemetryLog', handler1File), false);
    // Explicit user override works too
    const customAnalyzer = new CallFrequencyAnalyzer(index, 0.99, ['domainHelper']);
    assert.strictEqual(customAnalyzer.shouldKeepCall('domainHelper', handler1File), false);
  });

  test('ConceptExpander learns co-occurring terms from project vocabulary without hardcoded domains', () => {
    const index = new ProjectIndex();
    index.addFile(
      analyzeFile(
        'src/astronomy/orbital.ts',
        `
        export class OrbitalCalculator {
          /** Computes Kepler periapsis velocity. */
          computePeriapsis(eccentricity: number) { return eccentricity; }
        }
        export class TelemetryOrbit {
          /** Tracks periapsis telemetry metrics. */
          trackPeriapsis() {}
        }
      `,
        'typescript'
      )
    );

    const expander = new ConceptExpander(index, { apsis: ['apoapsis'] }, true);
    const expanded = expander.expand(['periapsis', 'apsis']);

    assert.ok(expanded.includes('periapsis'));
    assert.ok(expanded.includes('apoapsis'));
    // Learned from symbol co-occurrence in this codebase (not hardcoded!)
    assert.ok(expanded.includes('orbital') || expanded.includes('telemetry') || expanded.includes('kepler'));
  });

  test('SemanticRetriever BM25 ranks matching code symbols dynamically', () => {
    const index = new ProjectIndex();
    index.addFile(
      analyzeFile(
        'src/audio/transcoder.ts',
        `
        /** Converts raw PCM audio frames into opus packets. */
        export function encodeOpusPacket(pcmBuffer: Uint8Array) {}
      `,
        'typescript'
      )
    );
    index.addFile(
      analyzeFile(
        'src/math/vector.ts',
        `export function dotProduct(a: number[], b: number[]) { return 0; }`,
        'typescript'
      )
    );

    const router = new QueryRouter(index);
    const retriever = new SemanticRetriever(index);
    const query = router.parseQuery('Where are opus audio packets encoded?');
    const results = retriever.retrieve(query);

    assert.ok(results.length > 0);
    assert.strictEqual(results[0].symbolInfo?.name, 'encodeOpusPacket');
  });

  test('ProjectIndex.clear() clears symbolById as well as symbolsByName', () => {
    const index = new ProjectIndex();
    const meta = analyzeFile('src/a.ts', 'export function alpha() {}', 'typescript');
    index.addFile(meta);
    assert.ok(index.getSymbolById(meta.symbols[0].id));

    index.clear();
    assert.strictEqual(index.getSymbolById(meta.symbols[0].id), undefined);
    assert.strictEqual(index.totalFiles, 0);
    assert.strictEqual(index.totalSymbols, 0);
  });

  test('IgnorePatterns dynamically parses .gitignore rules and merges config', () => {
    const gitignore = `
      # Build artifacts
      custom_build/
      *.generated.ts
      secrets/local.json
    `;
    const parsed = parseIgnoreFile(gitignore);
    const cfg = resolveOrchidConfig({
      analysis: { excludeDirectories: ['node_modules'], excludeFilePatterns: ['*.map'] },
    });
    const merged = mergeIgnoreRules(cfg.analysis, parsed);

    assert.strictEqual(shouldIgnore('custom_build/out.ts', merged), true);
    assert.strictEqual(shouldIgnore('src/types.generated.ts', merged), true);
    assert.strictEqual(shouldIgnore('secrets/local.json', merged), true);
    assert.strictEqual(shouldIgnore('src/real.ts', merged), false);
  });
});

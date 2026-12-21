import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { ProjectIndex } from '../../src/core/knowledge/projectIndex';
import { buildProjectManifest, serializeManifestCompact } from '../../src/core/knowledge/manifestBuilder';
import { analyzeFile } from '../../src/core/analyzer/fileAnalyzer';
import { buildGraph } from '../../src/core/graph/graphBuilder';
import { QueryRouter } from '../../src/core/retrieval/queryRouter';
import { ContextPackager } from '../../src/core/packager/contextPackager';

suite('Manifest & Broad-Refactor Context Regression', () => {
  const loadTsFixture = () => {
    const fixtureRoot = path.resolve(__dirname, '../../../test/fixtures/ts-app');
    const relFiles: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) {
          relFiles.push(path.relative(fixtureRoot, full).replace(/\\/g, '/'));
        }
      }
    };
    walk(fixtureRoot);

    const metas = relFiles.map((f) =>
      analyzeFile(f, fs.readFileSync(path.join(fixtureRoot, f), 'utf8'), 'typescript')
    );
    const index = new ProjectIndex();
    index.build(metas);
    const graph = buildGraph(metas);
    return { fixtureRoot, index, graph, fileCount: relFiles.length };
  };

  test('buildProjectManifest creates compact JSON covering every file and unused local imports', () => {
    const { index, graph, fileCount } = loadTsFixture();
    const manifest = buildProjectManifest('ts-app', index, graph);

    assert.strictEqual(manifest.stats.files, fileCount);
    assert.strictEqual(manifest.tree.length, fileCount);
    assert.ok(manifest.edges.length > 0);
    assert.deepStrictEqual(manifest.files['services/refund.service.ts']?.d, ['../db/db']);
    assert.deepStrictEqual(manifest.files['services/refund.service.ts']?.u, ['./payment.service']);

    const compactJson = serializeManifestCompact(manifest);
    assert.ok(compactJson.length < 4000, `Compact manifest should stay small, got ${compactJson.length} chars`);
  });

  test('broad folder-split prompt includes ALL 14 files, tree, edges, manifest ref, and UnusedDeps', () => {
    const { fixtureRoot, index, graph, fileCount } = loadTsFixture();
    const prompt = 'Split them into separate folders to make them to work seamlessly';

    const router = new QueryRouter(index);
    const parsed = router.parseQuery(prompt);
    assert.strictEqual(parsed.intent, 'PROJECT_WIDE');

    const packager = new ContextPackager(index, graph);
    const pack = packager.package({
      query: prompt,
      maxTokens: 4000,
      format: 'xml',
      includeSnippets: true,
      includeBlastRadius: true,
      manifestPath: '.orchid/manifest.json',
      projectName: 'ts-app',
      readSource: (rel) => fs.readFileSync(path.join(fixtureRoot, rel), 'utf8'),
    });

    assert.strictEqual(pack.isProjectWide, true);
    assert.strictEqual(pack.totalIndexedFiles, fileCount);
    assert.strictEqual(pack.includedFiles.length, fileCount);
    assert.ok(pack.content.includes('<manifest_ref>.orchid/manifest.json</manifest_ref>'));
    assert.ok(pack.content.includes(`<coverage>Files mapped: ${fileCount}/${fileCount}`));
    assert.ok(pack.content.includes('<project_tree>'));
    assert.ok(pack.content.includes('<dependency_edges>'));
    assert.ok(pack.content.includes('api.controller.ts'));
    assert.ok(pack.content.includes('payment.service.ts'));
    assert.ok(pack.content.includes('UnusedDeps: ./payment.service'));
  });
});

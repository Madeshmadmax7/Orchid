import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { ProjectIndex } from '../../src/core/knowledge/projectIndex';
import { analyzeFile } from '../../src/core/analyzer/fileAnalyzer';
import { buildGraph } from '../../src/core/graph/graphBuilder';
import { ArchitectureAuditor } from '../../src/core/graph/architectureAuditor';
import { ContextPackager } from '../../src/core/packager/contextPackager';

suite('ArchitectureAuditor & Smart ContextPackager', () => {
  test('audits cycles, unused imports, dead exports, hotspots, and blast radius', () => {
    const aCode = `
import { bFunc } from './b';
import { unusedThing } from './c';
export function aFunc() { return bFunc(); }
export function deadExport() { return 42; }
`;
    const bCode = `
import { aFunc } from './a';
export function bFunc() { return aFunc; }
`;
    const cCode = `
export const unusedThing = 1;
`;
    const mainCode = `
import { aFunc } from './a';
export function bootstrap() { return aFunc(); }
`;

    const files = [
      analyzeFile('src/a.ts', aCode, 'typescript'),
      analyzeFile('src/b.ts', bCode, 'typescript'),
      analyzeFile('src/c.ts', cCode, 'typescript'),
      analyzeFile('src/main.ts', mainCode, 'typescript'),
    ];
    const index = new ProjectIndex();
    index.build(files);
    const graph = buildGraph(files);

    const audit = ArchitectureAuditor.auditArchitecture(index, graph);
    assert.strictEqual(audit.cycles.length, 1);
    assert.ok(audit.unusedImports.some((u) => u.filePath === 'src/a.ts' && u.specifiers.includes('unusedThing')));
    assert.ok(audit.deadExports.some((d) => d.symbolName === 'deadExport'));
    assert.ok(audit.hotspots.length > 0);

    const impact = ArchitectureAuditor.analyzeImpact('file:src/b.ts', index, graph, 4);
    assert.ok(impact.impactedFiles.includes('src/a.ts'));
    assert.ok(impact.impactedFiles.includes('src/main.ts'));
    assert.ok(impact.impactedEntryPoints.includes('src/main.ts'));
  });

  test('packages Markdown and XML smart context within budget including source snippets', () => {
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

    const index = new ProjectIndex();
    const metas = relFiles.map((rel) =>
      analyzeFile(rel, fs.readFileSync(path.join(fixtureRoot, rel), 'utf8'), 'typescript')
    );
    index.build(metas);
    const graph = buildGraph(metas);

    const packager = new ContextPackager(index, graph);
    const mdPack = packager.package({
      query: 'How does PaymentService verify payments?',
      maxTokens: 3000,
      format: 'markdown',
      includeSnippets: true,
      includeBlastRadius: true,
      readSource: (rel) => fs.readFileSync(path.join(fixtureRoot, rel), 'utf8'),
    });

    assert.strictEqual(mdPack.format, 'markdown');
    assert.ok(mdPack.tokenCount <= 3000);
    assert.ok(mdPack.snippetCount > 0);
    assert.ok(mdPack.content.includes('verifyPayment'));
    assert.ok(mdPack.content.includes('Blast Radius'));

    const xmlPack = packager.package({
      targetFiles: ['services/payment.service.ts'],
      maxTokens: 3000,
      format: 'xml',
      includeSnippets: true,
      readSource: (rel) => fs.readFileSync(path.join(fixtureRoot, rel), 'utf8'),
    });

    assert.strictEqual(xmlPack.format, 'xml');
    assert.ok(xmlPack.content.startsWith('<orchid_context>'));
    assert.ok(xmlPack.content.includes('<source_snippets>'));
    assert.ok(xmlPack.content.includes('services/payment.service.ts'));
  });
});

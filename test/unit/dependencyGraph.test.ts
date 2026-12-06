import * as assert from 'assert';
import { DependencyGraph } from '../../src/core/graph/dependencyGraph';
import { buildGraph } from '../../src/core/graph/graphBuilder';
import { analyzeFile } from '../../src/core/analyzer/fileAnalyzer';

suite('DependencyGraph & GraphBuilder', () => {
  test('supports basic graph CRUD, traversals, path finding, and cycle detection', () => {
    const graph = new DependencyGraph();
    graph.addNode({ id: 'file:a.ts', label: 'a.ts', kind: 'file', filePath: 'a.ts' });
    graph.addNode({ id: 'file:b.ts', label: 'b.ts', kind: 'file', filePath: 'b.ts' });
    graph.addNode({ id: 'file:c.ts', label: 'c.ts', kind: 'file', filePath: 'c.ts' });

    graph.addEdge('file:a.ts', 'file:b.ts', 'IMPORTS');
    graph.addEdge('file:b.ts', 'file:c.ts', 'IMPORTS');
    graph.addEdge('file:c.ts', 'file:a.ts', 'IMPORTS');

    assert.deepStrictEqual(graph.findPath('file:a.ts', 'file:c.ts', 4), [
      'file:a.ts',
      'file:b.ts',
      'file:c.ts',
    ]);

    const cycles = graph.findImportCycles();
    assert.strictEqual(cycles.length, 1);

    const restored = DependencyGraph.deserialize(graph.serialize());
    assert.strictEqual(restored.nodeCount, 3);
    assert.strictEqual(restored.edgeCount, 3);

    restored.removeNode('file:b.ts');
    assert.strictEqual(restored.hasNode('file:b.ts'), false);
    assert.deepStrictEqual(restored.getDirectDependencies('file:a.ts'), []);
  });

  test('buildGraph wires const arrow functions and resolves barrel exports', () => {
    const utilMeta = analyzeFile(
      'src/utils/math.ts',
      `export const add = (a: number, b: number) => a + b;`,
      'typescript'
    );
    const barrelMeta = analyzeFile(
      'src/utils/index.ts',
      `export * from './math';`,
      'typescript'
    );
    const mainMeta = analyzeFile(
      'src/app.ts',
      `import { add } from './utils';\nexport const run = () => add(1, 2);`,
      'typescript'
    );

    const graph = buildGraph([utilMeta, barrelMeta, mainMeta]);

    const appFileDeps = graph.getDirectDependencies('file:src/app.ts');
    assert.ok(appFileDeps.includes('file:src/utils/index.ts'));

    const runSym = mainMeta.symbols.find((s) => s.name === 'run')!;
    const addSym = utilMeta.symbols.find((s) => s.name === 'add')!;
    const runCalls = graph.getDependenciesByType(`symbol:${runSym.id}`, 'CALLS');
    assert.ok(runCalls.includes(`symbol:${addSym.id}`));
  });
});

import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { analyzeFile } from '../../src/core/analyzer/fileAnalyzer';
import { buildGraph } from '../../src/core/graph/graphBuilder';

suite('PythonAnalyzer & Python Dependency Graph', () => {
  test('extracts multiline defs, docstrings, decorators, calls, raises, and relative imports', () => {
    const code = `
from ..core import AuthService
from fastapi import HTTPException

class VoiceHandler:
    """Handles voice request routing."""
    retries: int = 3

    @trace("voice")
    async def handle_voice(
        self,
        audio: str,
        rate: int = 16000
    ) -> dict:
        """Process incoming audio bytes."""
        # def fake_comment_func(): pass
        if not audio:
            raise ValueError("Empty audio")
        return self.auth.verify(audio)
`;

    const meta = analyzeFile('backend/handlers/voice.py', code, 'python');
    const cls = meta.symbols.find((s) => s.name === 'VoiceHandler');
    assert.ok(cls);
    assert.strictEqual(cls!.summary, 'Handles voice request routing.');

    const method = meta.symbols.find((s) => s.name === 'handle_voice');
    assert.ok(method);
    assert.strictEqual(method!.kind, 'method');
    assert.strictEqual(method!.parentSymbol, 'VoiceHandler');
    assert.strictEqual(method!.isAsync, true);
    assert.strictEqual(method!.summary, 'Process incoming audio bytes.');
    assert.ok(method!.decorators?.includes('trace'));
    assert.ok(method!.calls?.includes('self.auth.verify'));
    assert.ok(method!.throws?.includes('ValueError'));
    assert.strictEqual(meta.symbols.find((s) => s.name === 'fake_comment_func'), undefined);

    const localImp = meta.imports.find((i) => i.source === '..core');
    assert.ok(localImp);
    assert.strictEqual(localImp!.isLocal, true);
    assert.strictEqual(localImp!.resolvedPath, 'backend/core');

    assert.ok(meta.exports.find((e) => e.name === 'VoiceHandler'));
  });

  test('builds IMPORTS, USES, and CALLS edges across python-app fixture', () => {
    const fixtureRoot = path.resolve(__dirname, '../../../test/fixtures/python-app');
    const relPaths = [
      'backend/main.py',
      'backend/services/__init__.py',
      'backend/services/voice_service.py',
    ];

    const metas = relPaths.map((rel) => {
      const content = fs.readFileSync(path.join(fixtureRoot, rel), 'utf8');
      return analyzeFile(rel, content, 'python');
    });

    const graph = buildGraph(metas);
    const mainDeps = graph.getDependenciesByType('file:backend/main.py', 'IMPORTS');
    assert.ok(mainDeps.includes('file:backend/services/voice_service.py'));

    const voiceSvcDeps = graph.getDependenciesByType(
      'file:backend/services/voice_service.py',
      'IMPORTS'
    );
    assert.ok(voiceSvcDeps.includes('file:backend/main.py'));

    const voiceEndpoint = metas[0].symbols.find((s) => s.name === 'voice_endpoint')!;
    const calls = graph.getDependenciesByType(`symbol:${voiceEndpoint.id}`, 'CALLS');
    assert.ok(calls.some((id) => id.includes('VoiceProcessor')));
  });
});

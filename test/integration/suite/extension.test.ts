import * as assert from 'assert';
import * as vscode from 'vscode';

suite('Orchid Extension Host Integration', () => {
  test('registers Orchid commands and activates cleanly', async () => {
    const ext = vscode.extensions.getExtension('orchid-dev.orchid');
    assert.ok(ext, 'Orchid extension should be discoverable');
    await ext.activate();
    assert.strictEqual(ext.isActive, true);

    const commands = await vscode.commands.getCommands(true);
    for (const cmd of [
      'orchid.analyzeProject',
      'orchid.reindexChanged',
      'orchid.enrichWithAI',
      'orchid.clearCache',
      'orchid.copyLastTokenReport',
      'orchid.search',
      'orchid.showOverview',
    ]) {
      assert.ok(commands.includes(cmd), `Command ${cmd} should be registered`);
    }
  });
});

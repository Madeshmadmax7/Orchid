import * as assert from 'assert';
import * as path from 'path';
import { OrchidMcpServer } from '../../src/adapters/mcp/mcpServer';

suite('Orchid Local MCP Server', () => {
  test('handles initialize, tools/list, and all 5 Orchid MCP tool calls', async () => {
    const fixtureRoot = path.resolve(__dirname, '../../../test/fixtures/ts-app');
    const server = new OrchidMcpServer(fixtureRoot);

    const initResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
    });
    assert.ok(initResp && !initResp.error);
    assert.strictEqual((initResp.result as { serverInfo: { name: string } }).serverInfo.name, 'orchid-mcp');

    const listResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    });
    const tools = (listResp!.result as { tools: Array<{ name: string }> }).tools;
    assert.strictEqual(tools.length, 6);
    assert.ok(tools.some((t) => t.name === 'orchid_get_manifest'));

    // Manifest
    const manifestResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 21,
      method: 'tools/call',
      params: { name: 'orchid_get_manifest', arguments: {} },
    });
    const manifestText = (manifestResp!.result as { content: Array<{ text: string }> }).content[0].text;
    const parsedManifest = JSON.parse(manifestText) as {
      tree: string[];
      files: Record<string, { d: string[]; u?: string[] }>;
      edges: Array<[string, string]>;
    };
    assert.strictEqual(parsedManifest.tree.length, 14);
    assert.ok(parsedManifest.files['services/refund.service.ts']?.u?.includes('./payment.service'));
    assert.ok(parsedManifest.edges.length > 0);

    // Search symbols
    const searchResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'orchid_search_symbols', arguments: { query: 'PaymentService' } },
    });
    const searchText = (searchResp!.result as { content: Array<{ text: string }> }).content[0].text;
    assert.ok(searchText.includes('PaymentService'));

    // Context pack
    const packResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'orchid_get_context_pack',
        arguments: { query: 'verifyPayment', format: 'xml', maxTokens: 2500 },
      },
    });
    const packText = (packResp!.result as { content: Array<{ text: string }> }).content[0].text;
    assert.ok(packText.includes('<orchid_context>'));
    assert.ok(packText.includes('verifyPayment'));

    // Impact radius
    const impactResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'orchid_get_impact_radius', arguments: { target: 'db.ts' } },
    });
    const impactText = (impactResp!.result as { content: Array<{ text: string }> }).content[0].text;
    assert.ok(impactText.includes('payment.service.ts'));

    // Architecture audit
    const auditResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'orchid_audit_architecture', arguments: {} },
    });
    const auditText = (auditResp!.result as { content: Array<{ text: string }> }).content[0].text;
    assert.ok(auditText.includes('hotspots'));

    // Trace path
    const traceResp = await server.handleRequest({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: {
        name: 'orchid_trace_path',
        arguments: { source: 'api.controller.ts', target: 'db.ts' },
      },
    });
    const traceText = (traceResp!.result as { content: Array<{ text: string }> }).content[0].text;
    assert.ok(traceText.includes('payment.service.ts'));
  });
});

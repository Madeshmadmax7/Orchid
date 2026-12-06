// ============================================================================
// Orchid — Stdio MCP Server Entrypoint
// ============================================================================

import * as readline from 'readline';
import * as path from 'path';
import { OrchidMcpServer, JsonRpcRequest } from './mcpServer';

function resolveWorkspaceArg(): string {
  const idx = process.argv.indexOf('--workspace');
  if (idx >= 0 && process.argv[idx + 1]) {
    return path.resolve(process.argv[idx + 1]);
  }
  if (process.env.ORCHID_WORKSPACE) {
    return path.resolve(process.env.ORCHID_WORKSPACE);
  }
  return process.cwd();
}

const server = new OrchidMcpServer(resolveWorkspaceArg());

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity,
});

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  try {
    const req = JSON.parse(trimmed) as JsonRpcRequest;
    const response = await server.handleRequest(req);
    if (response) {
      process.stdout.write(JSON.stringify(response) + '\n');
    }
  } catch (err) {
    const parseError = {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32700,
        message: err instanceof Error ? err.message : 'Invalid JSON-RPC payload',
      },
    };
    process.stdout.write(JSON.stringify(parseError) + '\n');
  }
});

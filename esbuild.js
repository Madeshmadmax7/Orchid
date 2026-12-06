// @ts-check
const esbuild = require('esbuild');
const fs = require('fs');
const path = require('path');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

async function main() {
  if (production) {
    for (const mapName of ['extension.js.map', 'mcp-server.js.map']) {
      const mapFile = path.join(__dirname, 'dist', mapName);
      if (fs.existsSync(mapFile)) {
        fs.rmSync(mapFile, { force: true });
      }
    }
  }

  const common = {
    bundle: true,
    format: /** @type {const} */ ('cjs'),
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: /** @type {const} */ ('node'),
    logLevel: /** @type {const} */ ('info'),
    target: 'node18',
  };

  const extCtx = await esbuild.context({
    ...common,
    entryPoints: ['src/extension.ts'],
    outfile: 'dist/extension.js',
    external: ['vscode'],
  });

  const mcpCtx = await esbuild.context({
    ...common,
    entryPoints: ['src/adapters/mcp/cli.ts'],
    outfile: 'dist/mcp-server.js',
  });

  if (watch) {
    await Promise.all([extCtx.watch(), mcpCtx.watch()]);
    console.log('[esbuild] Watching extension & MCP server...');
  } else {
    await Promise.all([extCtx.rebuild(), mcpCtx.rebuild()]);
    await Promise.all([extCtx.dispose(), mcpCtx.dispose()]);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

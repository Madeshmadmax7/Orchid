# Orchid

**Orchid** is a local-first codebase intelligence extension for Visual Studio Code. It maps symbols, dependencies, and blast radius across **TypeScript, JavaScript, React (TSX/JSX), Python, Go, Rust, and Java**, packages AST-compressed context for any AI assistant, and exposes your project graph over a built-in **MCP server**.

## Key Features

- **1-Click Smart Context Packager (Works with Any AI)**: Package targeted architecture maps, call graphs, blast radius, and exact line-bounded source snippets in Markdown or XML (Claude) within a chosen token budget—no Copilot subscription required.
- **Interactive Architecture Studio**: Explore an interactive dependency graph, inspect file/symbol **Blast Radius** before editing, and run deterministic **Health Audits** (circular imports, unused imports, unreferenced exports, coupling hotspots).
- **Local MCP Server (`dist/mcp-server.js`)**: Expose `orchid_search_symbols`, `orchid_get_context_pack`, `orchid_get_impact_radius`, `orchid_audit_architecture`, and `orchid_trace_path` to Claude Code, Cursor, Windsurf, or Antigravity via `Orchid: Copy Local MCP Server Config`.
- **Multi-Language Structural Indexing**: Parses TypeScript, JavaScript, Python, Go, Rust, and Java locally, resolving `tsconfig.json`/`jsconfig.json` path aliases, `.gitignore`/`.orchidignore`, and module dependencies.
- **`@orchid` Chat + BYOK Support**: Works with VS Code Language Models or Bring Your Own Key (OpenAI, OpenRouter, Anthropic, Gemini, local Ollama) stored in VS Code `SecretStorage`.

## Development & Verification

```bash
npm install
npm run compile
npm run lint
npm run test:unit
npm run build
```

## Licensing

Includes a free tier (indexing, explorer, symbol search, single-file context copy) and a 14-day local Pro trial (Architecture Studio, multi-file Smart Context Packager, MCP Server, Health Audit), with pluggable LemonSqueezy / Gumroad / custom license key validation (`orchid.license.*`).

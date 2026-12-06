# Changelog

## 0.3.0
- Added multi-language structural analyzers for **Go, Rust, and Java** alongside TypeScript, JavaScript, React, and Python.
- Added **ArchitectureAuditor** (`analyzeImpact` blast radius, import cycle detection, unused imports, unreferenced exports, and coupling hotspots).
- Added **Smart Context Packager** (`ContextPackager`) supporting Markdown and XML payloads, token budgeting, blast radius, and source snippet slicing (`orchid.copySmartContext`, `orchid.copyFileContext`).
- Added standalone **Local Stdio MCP Server** (`dist/mcp-server.js`) exposing 5 Orchid tools plus `orchid.copyMcpConfig`.
- Added **Interactive Orchid Architecture Studio** WebviewPanel (`orchid.openStudio`) with zoomable SVG graph, blast-radius inspector, packager workbench, and health audit dashboard.
- Added **BYOK AI Client** (OpenAI-compatible / Ollama, Anthropic, Gemini via `SecretStorage`), **Pro License Manager** (14-day trial + LemonSqueezy/Gumroad/custom validation), and 128x128 marketplace `resources/icon.png`.

## 0.2.0
- Restructured codebase into pure, unit-testable `src/core` engine and `src/adapters/vscode` integration layer.
- Replaced hardcoded React/domain noise sets and synonym dictionaries with dynamic call-frequency (IDF) filtering, dynamic project co-occurrence, and configurable VS Code settings (`orchid.*`).
- Added local BM25 + identifier-aware semantic retrieval, dynamic `.gitignore`/`.orchidignore` loading, and `tsconfig.json` / `jsconfig.json` path-alias resolution.
- Upgraded Python analyzer to extract docstrings, multiline signatures, calls, exceptions (`raise`), exports, and local/relative imports wired into the dependency graph.
- Fixed critical bugs: arrow-function symbol classification, multi-turn chat history serialization, multi-tool execution loops, workspace path-boundary enforcement, Windows tree-view paths, `ProjectIndex.clear()`, and `.vscodeignore` VSIX packaging.

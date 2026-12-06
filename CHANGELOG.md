# Changelog

## 0.2.0
- Restructured codebase into pure, unit-testable `src/core` engine and `src/adapters/vscode` integration layer.
- Replaced hardcoded React/domain noise sets and synonym dictionaries with dynamic call-frequency (IDF) filtering, dynamic project co-occurrence, and configurable VS Code settings (`orchid.*`).
- Added local BM25 + identifier-aware semantic retrieval, dynamic `.gitignore`/`.orchidignore` loading, and `tsconfig.json` / `jsconfig.json` path-alias resolution.
- Upgraded Python analyzer to extract docstrings, multiline signatures, calls, exceptions (`raise`), exports, and local/relative imports wired into the dependency graph.
- Fixed critical bugs: arrow-function symbol classification, multi-turn chat history serialization, multi-tool execution loops, workspace path-boundary enforcement, Windows tree-view paths, `ProjectIndex.clear()`, and `.vscodeignore` VSIX packaging.

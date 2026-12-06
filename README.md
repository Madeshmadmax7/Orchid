# Orchid

Orchid is a local codebase intelligence and AI context-compression extension for Visual Studio Code. It builds a persistent AST symbol index and dependency graph across TypeScript, JavaScript, and Python repositories so AI coding assistants receive targeted, budget-controlled architectural context instead of noisy full-file dumps.

## Core Capabilities

- **Deterministic Multi-Language Structural Indexing**: Parses TypeScript, JavaScript, React (TSX/JSX), and Python into symbols, imports, exports, inheritance, call sites, and error paths.
- **Dynamic Path & Ignore Resolution**: Reads `tsconfig.json`/`jsconfig.json` path aliases (`@/*`, `baseUrl`), Python relative/package imports, `.gitignore`, and `.orchidignore`.
- **Adaptive Retrieval & Compression**: Combines exact symbol resolution, dependency-graph traversal, dynamic project-vocabulary expansion, and local BM25 scoring with dynamic call-frequency filtering.
- **Model-Aware `@orchid` Chat Participant**: Discovers available VS Code chat models, adapts context budgets dynamically to the selected model's window, and supports safe workspace-bounded edits.
- **Clean Local Storage**: Stores index state in VS Code extension storage by default so your repository remains clean.

## Development

```bash
npm install
npm run compile
npm run lint
npm run test:unit
npm run build
```

## Configuration

All behavior is configurable via `orchid.*` settings in VS Code Settings (`storage.mode`, `analysis.*`, `ai.*`, `retrieval.*`).

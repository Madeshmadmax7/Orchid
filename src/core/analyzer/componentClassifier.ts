// ============================================================================
// Orchid — Component Classifier
// ============================================================================
// Classifies source files across JS/TS/Python using configurable rules,
// file naming conventions, directory structure, and extracted symbols.
// ============================================================================

import * as path from 'path';
import { ComponentType, SymbolInfo } from '../types';
import { CustomComponentRule } from '../config/orchidConfig';
import { normalizePath } from '../utils/fileUtils';

const EXT_PATTERN = '(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java)';

const FILE_NAME_PATTERNS: [RegExp, ComponentType][] = [
  [new RegExp(`[._-]controller\\.${EXT_PATTERN}$`, 'i'), 'controller'],
  [new RegExp(`[._-]service\\.${EXT_PATTERN}$`, 'i'), 'service'],
  [new RegExp(`[._-]repository\\.${EXT_PATTERN}$`, 'i'), 'repository'],
  [new RegExp(`[._-]gateway\\.${EXT_PATTERN}$`, 'i'), 'gateway'],
  [new RegExp(`[._-]middleware\\.${EXT_PATTERN}$`, 'i'), 'middleware'],
  [new RegExp(`[._-]guard\\.${EXT_PATTERN}$`, 'i'), 'guard'],
  [new RegExp(`[._-]pipe\\.${EXT_PATTERN}$`, 'i'), 'pipe'],
  [new RegExp(`[._-]interceptor\\.${EXT_PATTERN}$`, 'i'), 'interceptor'],
  [new RegExp(`[._-]decorator\\.${EXT_PATTERN}$`, 'i'), 'decorator'],
  [new RegExp(`[._-]module\\.${EXT_PATTERN}$`, 'i'), 'module'],
  [new RegExp(`[._-](model|entity|dto|schema)\\.${EXT_PATTERN}$`, 'i'), 'model'],
  [new RegExp(`[._-]interface\\.${EXT_PATTERN}$`, 'i'), 'interface'],
  [new RegExp(`[._-]types?\\.${EXT_PATTERN}$`, 'i'), 'type'],
  [new RegExp(`[._-]enum\\.${EXT_PATTERN}$`, 'i'), 'enum'],
  [new RegExp(`[._-]constants?\\.${EXT_PATTERN}$`, 'i'), 'constant'],
  [new RegExp(`[._-]config\\.${EXT_PATTERN}$`, 'i'), 'config'],
  [new RegExp(`[._-]handler\\.${EXT_PATTERN}$`, 'i'), 'handler'],
  [new RegExp(`[._-]hook\\.${EXT_PATTERN}$`, 'i'), 'hook'],
  [new RegExp(`[._-](utils?|helpers?)\\.${EXT_PATTERN}$`, 'i'), 'utility'],
  [new RegExp(`\\.(spec|test|e2e-spec|e2e)\\.${EXT_PATTERN}$`, 'i'), 'test'],
  [/^test_.*\.py$/i, 'test'],
  [/_test\.py$/i, 'test'],
  [/_test\.go$/i, 'test'],
  [/Test\.java$/i, 'test'],
];

const DIRECTORY_PATTERNS: Record<string, ComponentType> = {
  controllers: 'controller',
  routes: 'controller',
  routers: 'controller',
  services: 'service',
  repositories: 'repository',
  models: 'model',
  schemas: 'model',
  entities: 'model',
  middleware: 'middleware',
  middlewares: 'middleware',
  guards: 'guard',
  pipes: 'pipe',
  interceptors: 'interceptor',
  decorators: 'decorator',
  modules: 'module',
  hooks: 'hook',
  utils: 'utility',
  utilities: 'utility',
  helpers: 'utility',
  components: 'component',
  pages: 'component',
  views: 'component',
  screens: 'component',
  layouts: 'component',
  widgets: 'component',
  config: 'config',
  configs: 'config',
  constants: 'constant',
  types: 'type',
  interfaces: 'interface',
  enums: 'enum',
  handlers: 'handler',
  gateways: 'gateway',
  __tests__: 'test',
  tests: 'test',
  test: 'test',
  spec: 'test',
};

const MAIN_FILES = new Set([
  'main.ts', 'main.tsx', 'main.js', 'main.jsx',
  'index.ts', 'index.tsx', 'index.js', 'index.jsx',
  'app.ts', 'app.tsx', 'app.js', 'app.jsx',
  'server.ts', 'server.js',
  'main.py', 'app.py', 'server.py', 'wsgi.py', 'asgi.py', 'run.py', '__init__.py',
  'main.go', 'main.rs', 'lib.rs', 'main.java', 'application.java',
]);

/**
 * Classifies a file into a ComponentType using user rules, naming, directory, and symbols.
 */
export function classifyComponent(
  filePath: string,
  symbols: SymbolInfo[],
  customRules?: CustomComponentRule[]
): ComponentType {
  const normalized = normalizePath(filePath);
  const fileName = path.posix.basename(normalized);

  // 0. User-configured custom classification rules take top precedence
  if (customRules && customRules.length > 0) {
    for (const rule of customRules) {
      try {
        const regex = new RegExp(rule.pattern, 'i');
        if (regex.test(normalized)) {
          return rule.type;
        }
      } catch {
        // Ignore invalid user regex
      }
    }
  }

  // 1. Entry points
  if (MAIN_FILES.has(fileName.toLowerCase())) {
    return 'main';
  }

  // 2. File name patterns
  for (const [pattern, type] of FILE_NAME_PATTERNS) {
    if (pattern.test(fileName)) {
      return type;
    }
  }

  // 3. Directory-based classification (deepest matching folder wins)
  const dirs = path.posix.dirname(normalized).split('/');
  for (let i = dirs.length - 1; i >= 0; i--) {
    const dir = dirs[i].toLowerCase();
    if (dir in DIRECTORY_PATTERNS) {
      return DIRECTORY_PATTERNS[dir];
    }
  }

  // 4. Content / symbol heuristics
  return classifyByContent(symbols, fileName);
}

function classifyByContent(symbols: SymbolInfo[], fileName: string): ComponentType {
  if (symbols.some((s) => s.kind === 'react-component')) {
    return 'component';
  }

  const hasHook = symbols.some(
    (s) =>
      s.name.startsWith('use') &&
      s.name.length > 3 &&
      s.name[3] === s.name[3].toUpperCase() &&
      (s.kind === 'function' || s.kind === 'constant')
  );
  if (hasHook) {
    return 'hook';
  }

  const decoratorTypes = new Set(
    symbols.flatMap((s) => s.decorators ?? []).map((d) => d.toLowerCase())
  );

  if (decoratorTypes.has('controller')) return 'controller';
  if (decoratorTypes.has('injectable')) return 'service';
  if (decoratorTypes.has('module')) return 'module';
  if (decoratorTypes.has('guard') || decoratorTypes.has('useguards')) return 'guard';
  if (decoratorTypes.has('middleware')) return 'middleware';

  const totalCount = symbols.length;
  if (totalCount > 0) {
    if (symbols.filter((s) => s.kind === 'interface').length / totalCount > 0.5) return 'interface';
    if (symbols.filter((s) => s.kind === 'type').length / totalCount > 0.5) return 'type';
    if (symbols.filter((s) => s.kind === 'enum').length / totalCount > 0.5) return 'enum';
  }

  for (const sym of symbols) {
    if (sym.heritage?.extends) {
      for (const ext of sym.heritage.extends) {
        const lower = ext.toLowerCase();
        if (lower.includes('controller')) return 'controller';
        if (lower.includes('service')) return 'service';
        if (lower.includes('repository')) return 'repository';
        if (lower.includes('gateway')) return 'gateway';
        if (lower.includes('module')) return 'module';
        if (lower.includes('component')) return 'component';
      }
    }
  }

  if (/^use[A-Z]/.test(fileName)) {
    return 'hook';
  }

  const allConstants = symbols.every(
    (s) => s.kind === 'constant' || s.kind === 'variable' || s.kind === 'type'
  );
  if (allConstants && symbols.length > 0) {
    return 'constant';
  }

  return 'unknown';
}

import * as assert from 'assert';
import * as ts from 'typescript';
import {
  extractImports,
  extractExports,
  isLocalImport,
  resolveLocalImport,
} from '../../src/core/analyzer/dependencyAnalyzer';
import { parseTsConfigAliases } from '../../src/core/analyzer/pathAliasResolver';

function parse(code: string): ts.SourceFile {
  return ts.createSourceFile('test.ts', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

suite('DependencyAnalyzer & PathAliasResolver', () => {
  test('extracts named, default, namespace, and require imports', () => {
    const source = parse(`
      import { UserService } from './users/user.service';
      import express from 'express';
      import * as path from 'path';
      const config = require('./config');
      console.log(UserService, express, path, config);
    `);
    const imports = extractImports(source, 'src/payments/payment.service.ts');

    assert.strictEqual(imports.length, 4);
    assert.strictEqual(imports[0].isLocal, true);
    assert.strictEqual(imports[0].isUnused, false);
    assert.strictEqual(imports[1].isLocal, false);
    assert.strictEqual(imports[2].isNamespace, true);
    assert.strictEqual(imports[3].source, './config');
    assert.strictEqual(imports[3].isLocal, true);
  });

  test('resolves tsconfig path aliases dynamically', () => {
    const tsconfig = `{
      // comment allowed in tsconfig
      "compilerOptions": {
        "baseUrl": ".",
        "paths": {
          "@/*": ["src/*"],
          "@shared/*": ["src/shared/*"]
        }
      }
    }`;
    const aliasConfig = parseTsConfigAliases(tsconfig);
    const source = parse(`
      import { AuthService } from '@/services/auth';
      import { db } from '@shared/db';
      import axios from 'axios';
    `);

    const imports = extractImports(source, 'src/controllers/api.ts', aliasConfig);
    assert.strictEqual(imports[0].isLocal, true);
    assert.strictEqual(imports[0].resolvedPath, 'src/services/auth');
    assert.strictEqual(imports[1].isLocal, true);
    assert.strictEqual(imports[1].resolvedPath, 'src/shared/db');
    assert.strictEqual(imports[2].isLocal, false);
  });

  test('extracts exports including re-exports and default export', () => {
    const source = parse(`
      export class UserService {}
      export const handler = () => {};
      export { Other } from './other';
      export * from './types';
      class Config {}
      export default Config;
    `);
    const exports = extractExports(source);

    assert.ok(exports.find((e) => e.name === 'UserService' && e.kind === 'class'));
    assert.ok(exports.find((e) => e.name === 'handler' && e.kind === 'function'));
    assert.ok(exports.find((e) => e.name === 'Other' && e.isReExport));
    assert.ok(exports.find((e) => e.name === '*' && e.isReExport));
    assert.ok(exports.find((e) => e.name === 'Config' && e.isDefault));
  });

  test('isLocalImport and resolveLocalImport helpers', () => {
    assert.strictEqual(isLocalImport('./utils'), true);
    assert.strictEqual(isLocalImport('../shared/db'), true);
    assert.strictEqual(isLocalImport('express'), false);
    assert.strictEqual(
      resolveLocalImport('../shared/database', 'src/users/user.repository.ts'),
      'src/shared/database'
    );
  });
});

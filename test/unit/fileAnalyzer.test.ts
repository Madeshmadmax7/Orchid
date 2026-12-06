import * as assert from 'assert';
import { analyzeFile, hasFileChanged } from '../../src/core/analyzer/fileAnalyzer';

suite('FileAnalyzer', () => {
  test('analyzes a complete TypeScript service file', () => {
    const code = `
      import { Database } from '../shared/database';
      export interface User { id: string; email: string; }
      export class UserService {
        private db: Database;
        constructor(db: Database) { this.db = db; }
        async findById(id: string): Promise<User | null> {
          return this.db.findOne('users', { id });
        }
      }
    `;

    const metadata = analyzeFile('src/users/user.service.ts', code, 'typescript');
    assert.strictEqual(metadata.filePath, 'src/users/user.service.ts');
    assert.strictEqual(metadata.language, 'typescript');
    assert.strictEqual(metadata.fileType, 'service');
    assert.strictEqual(metadata.charCount, code.length);

    const findById = metadata.symbols.find((s) => s.name === 'findById');
    assert.ok(findById);
    assert.strictEqual(findById!.parentSymbol, 'UserService');
    assert.strictEqual(findById!.isAsync, true);
  });

  test('detects file changes via hash and analyzes JSX React component', () => {
    const meta1 = analyzeFile('test.ts', 'const x = 1;', 'typescript');
    assert.strictEqual(hasFileChanged('const x = 1;', meta1.hash), false);
    assert.strictEqual(hasFileChanged('const x = 2;', meta1.hash), true);

    const tsx = `
      import React from 'react';
      export const Button = ({ label }: { label: string }) => <button>{label}</button>;
    `;
    const meta2 = analyzeFile('src/components/Button.tsx', tsx, 'typescriptreact');
    assert.strictEqual(meta2.fileType, 'component');
    assert.strictEqual(
      meta2.symbols.find((s) => s.name === 'Button')?.kind,
      'react-component'
    );
  });
});

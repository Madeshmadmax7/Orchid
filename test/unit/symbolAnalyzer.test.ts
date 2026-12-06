import * as assert from 'assert';
import * as ts from 'typescript';
import { extractSymbols } from '../../src/core/analyzer/symbolAnalyzer';

function parse(code: string, fileName: string = 'test.ts'): ts.SourceFile {
  const kind = fileName.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : fileName.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : fileName.endsWith('.js')
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;

  return ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, kind);
}

suite('SymbolAnalyzer', () => {
  test('extracts class declarations and members', () => {
    const source = parse(`
      export class PaymentService {
        private amount: number;
        constructor(amount: number) {
          this.amount = amount;
        }
        async processPayment(): Promise<boolean> {
          return true;
        }
      }
    `);
    const symbols = extractSymbols(source, 'payment.service.ts');

    const cls = symbols.find((s) => s.name === 'PaymentService');
    assert.ok(cls);
    assert.strictEqual(cls!.kind, 'class');
    assert.strictEqual(cls!.isExported, true);

    const ctor = symbols.find((s) => s.name === 'constructor');
    assert.ok(ctor);
    assert.strictEqual(ctor!.parentSymbol, 'PaymentService');

    const method = symbols.find((s) => s.name === 'processPayment');
    assert.ok(method);
    assert.strictEqual(method!.kind, 'method');
    assert.strictEqual(method!.isAsync, true);
    assert.strictEqual(method!.parentSymbol, 'PaymentService');
  });

  test('extracts function declarations', () => {
    const source = parse(`
      export function calculateTotal(items: number[]): number {
        return items.reduce((sum, item) => sum + item, 0);
      }
      function helperFunc(): void {}
    `);
    const symbols = extractSymbols(source);

    const exported = symbols.find((s) => s.name === 'calculateTotal');
    assert.ok(exported);
    assert.strictEqual(exported!.kind, 'function');
    assert.strictEqual(exported!.isExported, true);
    assert.ok(exported!.parameters!.length > 0);

    const helper = symbols.find((s) => s.name === 'helperFunc');
    assert.ok(helper);
    assert.strictEqual(helper!.isExported, false);
  });

  test('classifies const arrow functions as function with calls and throws', () => {
    const source = parse(`
      export const fetchData = async (url: string): Promise<any> => {
        if (!url) throw new Error('Missing URL');
        return fetch(url);
      };

      const TIMEOUT = 3000;
    `);
    const symbols = extractSymbols(source, 'api.ts');

    const arrow = symbols.find((s) => s.name === 'fetchData');
    assert.ok(arrow);
    assert.strictEqual(arrow!.kind, 'function');
    assert.strictEqual(arrow!.isAsync, true);
    assert.strictEqual(arrow!.isExported, true);
    assert.ok(arrow!.calls?.includes('fetch'));
    assert.ok(arrow!.throws?.includes('Missing URL'));

    const constant = symbols.find((s) => s.name === 'TIMEOUT');
    assert.ok(constant);
    assert.strictEqual(constant!.kind, 'constant');
  });

  test('extracts arrow-function properties on object literals and classes', () => {
    const source = parse(`
      export const db = {
        query: async (sql: string) => runSql(sql),
      };
      export class Handler {
        onEvent = (id: string) => processEvent(id);
      }
    `);
    const symbols = extractSymbols(source, 'handler.ts');

    const querySym = symbols.find((s) => s.name === 'query' && s.parentSymbol === 'db');
    assert.ok(querySym);
    assert.strictEqual(querySym!.kind, 'method');
    assert.ok(querySym!.calls?.includes('runSql'));

    const handlerMethod = symbols.find(
      (s) => s.name === 'onEvent' && s.parentSymbol === 'Handler'
    );
    assert.ok(handlerMethod);
    assert.strictEqual(handlerMethod!.kind, 'method');
    assert.ok(handlerMethod!.calls?.includes('processEvent'));
  });

  test('extracts interfaces, heritage, enums, and type aliases', () => {
    const source = parse(`
      export interface Base { id: string; }
      export interface User extends Base { email: string; }
      export class Admin implements User { id = '1'; email = 'a@b.c'; }
      export enum Role { ADMIN, USER }
      export type ID = string;
    `);
    const symbols = extractSymbols(source);

    assert.strictEqual(symbols.find((s) => s.name === 'User')?.kind, 'interface');
    assert.deepStrictEqual(
      symbols.find((s) => s.name === 'User')?.heritage?.extends,
      ['Base']
    );
    assert.deepStrictEqual(
      symbols.find((s) => s.name === 'Admin')?.heritage?.implements,
      ['User']
    );
    assert.strictEqual(symbols.find((s) => s.name === 'Role')?.kind, 'enum');
    assert.strictEqual(symbols.find((s) => s.name === 'ID')?.kind, 'type');
  });

  test('detects React components in TSX', () => {
    const source = parse(
      `
      export function UserCard({ name }: { name: string }) {
        return <div className="card"><span>{name}</span></div>;
      }
      export const Badge = ({ label }: { label: string }) => <span>{label}</span>;
    `,
      'UserCard.tsx'
    );
    const symbols = extractSymbols(source, 'UserCard.tsx');

    assert.strictEqual(
      symbols.find((s) => s.name === 'UserCard')?.kind,
      'react-component'
    );
    assert.strictEqual(
      symbols.find((s) => s.name === 'Badge')?.kind,
      'react-component'
    );
  });
});

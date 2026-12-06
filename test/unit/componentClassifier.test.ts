import * as assert from 'assert';
import { classifyComponent } from '../../src/core/analyzer/componentClassifier';
import { SymbolInfo } from '../../src/core/types';

function makeSymbol(overrides: Partial<SymbolInfo>): SymbolInfo {
  return {
    id: 'test-id',
    name: 'Test',
    kind: 'class',
    startLine: 1,
    endLine: 10,
    isExported: true,
    ...overrides,
  };
}

suite('ComponentClassifier', () => {
  test('classifies TS and Python files by naming patterns', () => {
    assert.strictEqual(classifyComponent('src/users/user.service.ts', []), 'service');
    assert.strictEqual(classifyComponent('backend/user_service.py', []), 'service');
    assert.strictEqual(classifyComponent('src/auth/auth.controller.ts', []), 'controller');
    assert.strictEqual(classifyComponent('backend/auth_controller.py', []), 'controller');
    assert.strictEqual(classifyComponent('src/data/user.repository.ts', []), 'repository');
    assert.strictEqual(classifyComponent('src/payments/stripe.gateway.ts', []), 'gateway');
    assert.strictEqual(classifyComponent('src/auth/auth.middleware.ts', []), 'middleware');
    assert.strictEqual(classifyComponent('src/app/app.module.ts', []), 'module');
  });

  test('classifies TS and Python test files', () => {
    assert.strictEqual(classifyComponent('src/users/user.service.spec.ts', []), 'test');
    assert.strictEqual(classifyComponent('src/users/user.test.ts', []), 'test');
    assert.strictEqual(classifyComponent('backend/test_voice.py', []), 'test');
    assert.strictEqual(classifyComponent('backend/voice_test.py', []), 'test');
  });

  test('classifies by directory and custom user rules', () => {
    assert.strictEqual(
      classifyComponent('src/hooks/useAuth.ts', [
        makeSymbol({ name: 'useAuth', kind: 'function' }),
      ]),
      'hook'
    );
    assert.strictEqual(classifyComponent('src/utils/formatDate.ts', []), 'utility');
    assert.strictEqual(classifyComponent('src/models/user.ts', []), 'model');

    assert.strictEqual(
      classifyComponent('src/custom/billing.worker.ts', [], [
        { pattern: '\\.worker\\.ts$', type: 'handler' },
      ]),
      'handler'
    );
  });

  test('classifies React components, decorators, heritage, and entry points', () => {
    assert.strictEqual(
      classifyComponent('src/Button.tsx', [
        makeSymbol({ name: 'Button', kind: 'react-component' }),
      ]),
      'component'
    );
    assert.strictEqual(classifyComponent('src/main.ts', []), 'main');
    assert.strictEqual(classifyComponent('backend/main.py', []), 'main');
    assert.strictEqual(
      classifyComponent('src/users.ts', [
        makeSymbol({ name: 'Users', decorators: ['Controller'] }),
      ]),
      'controller'
    );
    assert.strictEqual(
      classifyComponent('src/custom.ts', [
        makeSymbol({ name: 'CustomService', heritage: { extends: ['BaseService'] } }),
      ]),
      'service'
    );
    assert.strictEqual(
      classifyComponent('src/misc/something.ts', [
        makeSymbol({ name: 'doStuff', kind: 'function' }),
      ]),
      'unknown'
    );
  });
});

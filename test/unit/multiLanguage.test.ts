import * as assert from 'assert';
import { analyzeFile } from '../../src/core/analyzer/fileAnalyzer';
import { buildGraph } from '../../src/core/graph/graphBuilder';

suite('Multi-Language Analyzers (Go, Rust, Java)', () => {
  test('analyzes Go structs, receiver methods, exported functions, and module imports', () => {
    const authGo = `
package auth

// TokenService validates session tokens.
type TokenService struct {
  Secret string
}

// Verify checks token validity.
func (s *TokenService) Verify(token string) bool {
  return len(token) > 0
}
`;
    const mainGo = `
package main

import (
  "fmt"
  "myapp/internal/auth"
)

func main() {
  svc := auth.TokenService{}
  fmt.Println(svc.Verify("abc"))
}
`;
    const authMeta = analyzeFile('internal/auth/token.go', authGo, 'go');
    const mainMeta = analyzeFile('cmd/main.go', mainGo, 'go');

    assert.strictEqual(authMeta.language, 'go');
    assert.strictEqual(mainMeta.fileType, 'main');
    const svc = authMeta.symbols.find((s) => s.name === 'TokenService');
    assert.ok(svc);
    assert.strictEqual(svc!.isExported, true);
    assert.strictEqual(svc!.summary, 'TokenService validates session tokens.');

    const verify = authMeta.symbols.find((s) => s.name === 'Verify');
    assert.ok(verify);
    assert.strictEqual(verify!.parentSymbol, 'TokenService');
    assert.strictEqual(verify!.kind, 'method');

    const graph = buildGraph([authMeta, mainMeta]);
    assert.ok(graph.nodeCount > 0);
  });

  test('analyzes Rust structs, traits, impl methods, pub exports, and crate uses', () => {
    const storeRs = `
/// Persists billing records.
pub struct BillingStore {
  pub path: String,
}

impl BillingStore {
  /// Writes an invoice record.
  pub async fn save(&self, id: &str) -> Result<(), String> {
    if id.is_empty() {
      panic!("empty id");
    }
    Ok(())
  }
}
`;
    const libRs = `
use crate::store::BillingStore;

pub fn run_billing(store: &BillingStore) {
  store.save("inv-1");
}
`;
    const storeMeta = analyzeFile('src/store.rs', storeRs, 'rust');
    const libMeta = analyzeFile('src/lib.rs', libRs, 'rust');

    const storeSym = storeMeta.symbols.find((s) => s.name === 'BillingStore');
    assert.ok(storeSym);
    assert.strictEqual(storeSym!.isExported, true);
    assert.strictEqual(storeSym!.summary, 'Persists billing records.');

    const saveSym = storeMeta.symbols.find((s) => s.name === 'save');
    assert.ok(saveSym);
    assert.strictEqual(saveSym!.parentSymbol, 'BillingStore');
    assert.strictEqual(saveSym!.isAsync, true);
    assert.ok(saveSym!.throws?.includes('empty id') || saveSym!.throws?.includes('panic!'));

    const graph = buildGraph([storeMeta, libMeta]);
    const libDeps = graph.getDependenciesByType('file:src/lib.rs', 'IMPORTS');
    assert.ok(libDeps.includes('file:src/store.rs'));
  });

  test('analyzes Java classes, heritage, constructors, methods, throws, and imports', () => {
    const repoJava = `
package com.acme.data;

public interface UserRepo {
  void findById(String id);
}
`;
    const svcJava = `
package com.acme.service;

import com.acme.data.UserRepo;

/** Orchestrates user operations. */
public class UserService implements UserRepo {
  public UserService() {}

  public void findById(String id) {
    if (id == null) {
      throw new IllegalArgumentException("id required");
    }
    loadFromDb(id);
  }
}
`;
    const repoMeta = analyzeFile('src/main/java/com/acme/data/UserRepo.java', repoJava, 'java');
    const svcMeta = analyzeFile('src/main/java/com/acme/service/UserService.java', svcJava, 'java');

    const svcSym = svcMeta.symbols.find((s) => s.name === 'UserService' && s.kind === 'class');
    assert.ok(svcSym);
    assert.strictEqual(svcSym!.isExported, true);
    assert.deepStrictEqual(svcSym!.heritage?.implements, ['UserRepo']);
    assert.strictEqual(svcSym!.summary, 'Orchestrates user operations.');

    const findSym = svcMeta.symbols.find((s) => s.name === 'findById');
    assert.ok(findSym);
    assert.ok(findSym!.calls?.includes('loadFromDb'));
    assert.ok(findSym!.throws?.includes('IllegalArgumentException'));

    const graph = buildGraph([repoMeta, svcMeta]);
    const svcDeps = graph.getDependenciesByType(
      'file:src/main/java/com/acme/service/UserService.java',
      'IMPORTS'
    );
    assert.ok(svcDeps.includes('file:src/main/java/com/acme/data/UserRepo.java'));
  });
});

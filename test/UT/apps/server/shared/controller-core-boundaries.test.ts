import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

function filesUnder(root: string, suffix: string) {
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith(suffix)).sort();
}

test('Server contracts, controllers and HTTP helpers use the supported module directories', () => {
  const domains = new Set(['observation', 'evaluation', 'diagnosis', 'optimization', 'project-auth']);
  const foundation = new Set(readdirSync('packages/core/foundation', { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => entry.name));
  for (const [root, suffix] of [['rest-interfaces', '.openapi.json'], ['src/controllers', '.ts'], ['src/http', '.ts']]) {
    const http = root === 'src/http';
    for (const file of filesUnder(resolve('apps/server', root), suffix)) {
      // Coding Demo keeps its existing entry points until its separate migration.
      if (!http && file === 'coding-demo' + suffix) continue;
      const parts = dirname(file).split(sep);
      const message = `Unexpected Server file location: ${root}/${file}`;
      if (http && parts[0] === 'shared') continue;
      if (http) assert.equal(parts[0], 'modules', message);
      const [group, owner] = http ? parts.slice(1) : parts;
      if (group === 'foundation') {
        assert.ok(foundation.has(owner), message);
      } else {
        assert.ok(domains.has(group), message);
      }
    }
  }
});

test('OpenAPI references resolve within the Server contract tree', () => {
  const root = resolve('apps/server/rest-interfaces');
  const contracts = new Map<string, unknown>();
  for (const file of filesUnder(root, '.openapi.json')) {
    const path = resolve(root, file);
    contracts.set(path, JSON.parse(readFileSync(path, 'utf8')));
  }
  assert.ok(contracts.size > 0);

  function check(source: string, value: unknown) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key !== '$ref') {
        check(source, child);
        continue;
      }
      assert.equal(typeof child, 'string');
      const [file, fragment] = child.split('#');
      const target = file ? resolve(dirname(source), decodeURIComponent(file)) : source;
      const message = `${relative(root, source)} → ${child}`;
      assert.ok(contracts.has(target), message);
      if (!fragment) continue;
      const pointer = decodeURIComponent(fragment);
      assert.ok(pointer.startsWith('/'), message);
      let node = contracts.get(target);
      for (const token of pointer.slice(1).split('/')) {
        const field = token.replaceAll('~1', '/').replaceAll('~0', '~');
        assert.ok(node && typeof node === 'object' && Object.hasOwn(node, field), message);
        node = (node as Record<string, unknown>)[field];
      }
    }
  }
  for (const [path, contract] of contracts) check(path, contract);
});

test('Controllers import Core through public module files', () => {
  const core = resolve('packages/core');
  const controllers = resolve('apps/server/src/controllers');
  const violations: string[] = [];

  for (const file of filesUnder(controllers, '.ts')) {
    const source = ts.createSourceFile(file, readFileSync(resolve(controllers, file), 'utf8'), ts.ScriptTarget.Latest, true);
    function check(node: ts.Node) {
      if (ts.isStringLiteralLike(node)) {
        const parent = node.parent;
        const modules = ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)
          || (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent))
          || (ts.isCallExpression(parent) && (parent.expression.kind === ts.SyntaxKind.ImportKeyword
            || (ts.isIdentifier(parent.expression) && parent.expression.text === 'require')));
        if (modules) {
          const fromCore = relative(core, resolve(controllers, file, '..', node.text)).split(sep);
          if (fromCore[0] !== '..' && fromCore.some(part => ['application', 'adapters'].includes(part))) {
            violations.push(file + ' → ' + node.text);
          }
        }
      }
      ts.forEachChild(node, check);
    }
    check(source);
  }

  assert.deepEqual(violations, []);
});

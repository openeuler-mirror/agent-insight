import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

test('Controllers import Core through public module files', () => {
  const core = resolve('packages/core');
  const controllers = resolve('apps/server/src/controllers');
  const violations: string[] = [];

  for (const file of readdirSync(controllers, { recursive: true, encoding: 'utf8' }).sort()) {
    if (!file.endsWith('.ts')) continue;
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

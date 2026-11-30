import assert from 'node:assert/strict';
import { relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import ts from 'typescript';

test('business adapters go through registered operations to open transaction sessions', () => {
  const root = process.cwd();
  const file = resolve(root, 'tsconfig.contracts.json');
  const read = ts.readConfigFile(file, ts.sys.readFile);
  assert.equal(read.error, undefined);
  const config = ts.parseJsonConfigFileContent(read.config, ts.sys, root);
  assert.deepEqual(config.errors, []);
  const program = ts.createProgram(config.fileNames, config.options);
  const types = program.getTypeChecker();
  const violations: string[] = [];

  for (const source of program.getSourceFiles()) {
    const name = relative(root, source.fileName).split(sep).join('/');
    if (!/^(packages\/core|apps\/server\/src)\//.test(name) || name.startsWith('packages/core/foundation/storage/')) continue;
    function check(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const method = types.getSymbolAtLocation(node.expression.name);
        if (method?.declarations?.some(decl => ts.isInterfaceDeclaration(decl.parent) && decl.parent.name.text === 'TransactionRunner')) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          violations.push(name + ':' + (line + 1) + ' ' + node.expression.name.text);
        }
      }
      ts.forEachChild(node, check);
    }
    check(source);
  }

  assert.deepEqual(violations, []);
});

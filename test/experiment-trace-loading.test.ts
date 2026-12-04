/* Copyright (c) 2026 Huawei Technologies Co., Ltd. SPDX-License-Identifier: Apache-2.0 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function callback(file: string, name: string, scope: Record<string, unknown>) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression = '';
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name && node.initializer) {
      const initializer = node.initializer;
      expression = ts.isCallExpression(initializer) && initializer.expression.getText(source) === 'useCallback'
        ? initializer.arguments[0].getText(source) : initializer.getText(source);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(expression, `${name} must exist in ${file}`);
  const script = ts.transpileModule(`const target = ${expression}; target;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return vm.runInNewContext(script, scope) as (page?: number) => Promise<void>;
}

function harness() {
  const state = { traces: [{ id: 'stale' }], total: 1, page: 1, loading: false, error: '', selectingAll: false,
    selected: new Map([['kept', { executionId: 'kept' }]]) };
  const scope: Record<string, unknown> = {
    user: 'alice', agentName: `jiuwen-ee-${'a'.repeat(32)}`, PAGE_SIZE: 20, SELECT_ALL_CAP: 1000,
    traceRequestIdRef: { current: 0 }, traceQuery: (page: number) => `/traces?page=${page}`,
    setTraces: (value: typeof state.traces) => { state.traces = value; },
    setTotal: (value: number) => { state.total = value; },
    setPage: (value: number) => { state.page = value; },
    setTracesLoading: (value: boolean) => { state.loading = value; },
    setLoading: (value: boolean) => { state.loading = value; },
    setTraceLoadError: (value: string) => { state.error = value; },
    setError: (value: string) => { state.error = value; },
    setSelectingAll: (value: boolean) => { state.selectingAll = value; },
    setSelected: (update: (previous: typeof state.selected) => typeof state.selected) => { state.selected = update(state.selected); },
    toSelectedCase: (trace: { id: string }) => ({ executionId: trace.id }),
  };
  return { state, scope };
}

const wizard = 'src/components/eval/ExperimentWizard.tsx';
const dialog = 'src/components/eval/AddExperimentCasesDialog.tsx';
const mappingError = '缺少该 Agent 的 Trace 名称映射，请更新客户端';

for (const [file, name] of [[wizard, 'loadTraces'], [dialog, 'load']]) {
  test(`${name}: mapping failures reach the error state and a later successful request clears them`, async () => {
    const { state, scope } = harness();
    let succeed = false;
    scope.apiFetch = async () => new Response(JSON.stringify(succeed ? { items: [{ id: 'correct' }], total: 1 }
      : { error: mappingError, code: 'JIUWEN_TRACE_AGENT_NAME_MISSING' }), { status: succeed ? 200 : 409 });
    const load = callback(file, name, scope);
    await load(1);
    assert.equal(state.error, mappingError);
    assert.equal(state.total, 0);
    assert.equal(state.traces.length, 0);
    assert.equal(state.loading, false);
    succeed = true;
    await load(1);
    assert.equal(state.error, '');
    assert.equal(state.traces[0].id, 'correct');
  });

  test(`${name}: a stale error response cannot replace a newer successful result`, async () => {
    const { state, scope } = harness();
    let finishFirst!: (response: Response) => void;
    const first = new Promise<Response>(resolve => { finishFirst = resolve; });
    let calls = 0;
    scope.apiFetch = () => ++calls === 1 ? first : Promise.resolve(new Response(JSON.stringify({ items: [{ id: 'new' }], total: 1 })));
    const load = callback(file, name, scope);
    const pending = load(1);
    await load(2);
    finishFirst(new Response(JSON.stringify({ error: mappingError }), { status: 409 }));
    await pending;
    assert.equal(state.error, '');
    assert.equal(state.traces[0].id, 'new');
    assert.equal(state.page, 2);
    assert.equal(state.loading, false);
  });
}

test('select all pages keeps prior selections without committing partial results after a failed page', async () => {
  const { state, scope } = harness();
  scope.total = 150;
  let calls = 0;
  scope.apiFetch = async () => ++calls === 1
    ? new Response(JSON.stringify({ items: Array.from({ length: 100 }, (_, i) => ({ id: `page-one-${i}` })) }))
    : new Response(JSON.stringify({ error: mappingError }), { status: 409 });
  await callback(wizard, 'selectAllPages', scope)();
  assert.equal(calls, 2);
  assert.deepEqual([...state.selected.keys()], ['kept']);
  assert.equal(state.error, mappingError);
  assert.equal(state.selectingAll, false);
});

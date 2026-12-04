import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import type { DemoSessionView } from '@/lib/demo/coding/types';
import { extractSuggestions } from '@/lib/demo/coding/suggestions';
import { createInitialState, parseState, transition } from '@/lib/demo/coding/state-machine';

function fixture() {
  const state = { diagnosisRunId: undefined as string | undefined, steps: { diagnose: { status: 'running', startedAt: 'attempt-1' } } };
  const runs = new Map<string, any>();
  const calls: string[] = [];
  const artifacts = { trajectory: { goal: 'task', events: [{ step_index: 0, event_id: 'e' }] }, output: [] as any[] };
  const runtime = {
    uuid: /^[\da-f-]{36}$/,
    history: () => [...runs.values()],
    getRun: (_user: string, id: string) => { const run = runs.get(id); if (!run) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return run; },
    checkAccess: async (ids: string[]) => { calls.push('access:' + ids.join(',')); },
    startRun: async (_user: string, executionId: string, _anchors: number[], runId: string) => {
      if (!runs.has(runId)) runs.set(runId, { runId, executionId, rootId: executionId, status: 'queued', anchors: [], ready: [] });
      return runs.get(runId);
    },
    resolveTraceTask: async () => 'execution',
  };
  const dependencies: Record<string, unknown> = {
    'node:crypto': { createHash },
    '@/lib/storage/prisma': { prisma: {} },
    '@/lib/diagnosis/runs': runtime,
    '@/lib/diagnosis/presentation': { reusableTraceRunId: (items: any[]) => items.find(item => ['queued', 'running', 'stopping', 'done'].includes(item.status))?.runId },
    './suggestions': { extractSuggestions, readDemoDiagnosis: async (_user: string, executionId: string, id: string) => {
      const run = runs.get(id); return run?.executionId === executionId && run.status === 'done' ? { run, artifacts } : null;
    } },
    './service': {
      loadDemoSession: async () => ({ state, runs: [{ step: 'round1', status: 'succeeded', executionId: 'execution' }] }),
      recordDemoDiagnosisRun: async (_user: string, _session: string, id: string) => { state.diagnosisRunId = id; },
      markDemoDiagnosis: async () => { calls.push('confirm'); state.steps.diagnose.status = 'awaiting_confirmation'; },
      completeDemoStep: async () => { calls.push('complete'); state.steps.diagnose.status = 'done'; },
      failDemoStep: async () => { calls.push('failed'); state.steps.diagnose.status = 'failed'; },
      demoError: (_code: string, message: string, status: number) => Object.assign(new Error(message), { status }),
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/demo/coding/diagnosis.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: (id: string) => {
    assert.ok(Object.hasOwn(dependencies, id), 'Unexpected dependency: ' + id); return dependencies[id];
  } });
  return { api: module.exports as Record<string, Function>, state, runs, calls, artifacts };
}

test('Demo retries address one current diagnosis and keep the step running until publication', async () => {
  const f = fixture();
  const first = await f.api.startDemoDiagnosis('owner', 'session');
  const second = await f.api.startDemoDiagnosis('owner', 'session');
  assert.equal(first.mode, 'generating'); assert.equal(first.diagnosisRunId, second.diagnosisRunId);
  assert.equal(f.runs.size, 1); assert.equal(f.state.steps.diagnose.status, 'running');
  assert.equal(f.state.diagnosisRunId, first.diagnosisRunId);
});

test('published empty reports complete Demo without fabricating suggestions', async () => {
  const f = fixture(); const first = await f.api.startDemoDiagnosis('owner', 'session');
  f.runs.get(first.diagnosisRunId).status = 'done';
  const result = await f.api.pollDemoDiagnosis('owner', 'session');
  assert.equal(result.mode, 'empty'); assert.equal(result.findings, 0); assert.ok(f.calls.includes('complete'));
});

test('published actionable findings wait for user confirmation and retain the report ID', async () => {
  const f = fixture(); const first = await f.api.startDemoDiagnosis('owner', 'session');
  f.runs.get(first.diagnosisRunId).status = 'done';
  f.artifacts.output = [{ step_index: 0, fm_list: [{ name: 'missing check', fm_type: 'plan.test', level: '高',
    development: { manifestation: { step_index: 0, event_id: 'e', note: 'manifestation' }, root_cause: { step_index: 0, event_id: 'e', note: 'cause' } },
    evidence: [{ event_id: 'e', quote: 'evidence' }], fix: { actions: [{ dimension: 'skill', action: 'add verification' }], verification: 'retest' },
  }] }];
  const result = await f.api.pollDemoDiagnosis('owner', 'session');
  assert.equal(result.mode, 'frozen'); assert.equal(result.diagnosisRunId, first.diagnosisRunId);
  assert.equal(f.state.steps.diagnose.status, 'awaiting_confirmation');
});

test('stopped or failed diagnoses fail the Demo step instead of polling forever', async () => {
  for (const status of ['stopped', 'failed']) {
    const f = fixture(); const first = await f.api.startDemoDiagnosis('owner', 'session');
    f.runs.get(first.diagnosisRunId).status = status;
    assert.equal((await f.api.pollDemoDiagnosis('owner', 'session')).mode, 'failed');
    assert.ok(f.calls.includes('failed'));
  }
});

test('Demo polling rejects a report bound to a different execution', async () => {
  const f = fixture(); const first = await f.api.startDemoDiagnosis('owner', 'session');
  f.runs.get(first.diagnosisRunId).executionId = 'other';
  await assert.rejects(f.api.pollDemoDiagnosis('owner', 'session'), /不匹配/);
});

test('Demo readiness counts only the current user’s root Traces in the selected workspace', async () => {
  let total: unknown = 2;
  let requests = 0;
  const dependencies: Record<string, unknown> = {
    '@/lib/storage-core/compat': {
      compatibleRequest: async (request: Request, target: string, fields: string[]) => {
        requests++;
        assert.equal(target, '/v1/compat/observe/data');
        assert.deepEqual([...fields].sort(), ['listPart', 'paginated', 'traceUser']);
        const query = new URL(request.url).searchParams;
        assert.equal(query.get('workspace_id'), 'selected');
        assert.equal(query.get('traceUser'), 'owner');
        assert.equal(query.get('listPart'), 'stats');
        assert.equal(query.has('includeSubagents'), false);
        return Response.json({ stats: { total } });
      },
    },
    '@/lib/diagnosis/core-trace': {},
    '@/lib/storage-core/experiments': {
      requireCoreExperimentContext: () => ({
        actor: { username: 'owner', workspace: 'selected' },
        request: new Request('http://web/api/demo/coding'),
        options: {},
      }),
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/demo/coding/trace.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, URL, URLSearchParams, Request, require: (id: string) => {
    assert.ok(Object.hasOwn(dependencies, id), 'Unexpected dependency: ' + id); return dependencies[id];
  } });
  const api = module.exports as { demoTraceCount: () => Promise<number> };
  assert.equal(await api.demoTraceCount(), 2);
  assert.equal(requests, 1);
  total = undefined;
  await assert.rejects(api.demoTraceCount(), /无法读取示例 Trace 数量/);
});

test('a late collected Trace is attached and tagged when the Core delegate returns a direct result', async () => {
  const run = { id: 'run', taskId: 'native-session', executionId: null as string | null, step: 'round1', status: 'succeeded' };
  const row = { id: 'session', stateJson: JSON.stringify(createInitialState()) };
  const tagged: string[] = [];
  let resolved = 0;
  const dependencies: Record<string, unknown> = {
    'node:crypto': {},
    './trace': {
      demoExecution: async () => { resolved++; return { id: 'collected-execution' }; },
      demoTraceRequest: async (path: string, method: string) => {
        if (method === 'POST') { tagged.push(path); return {}; }
        return [{ id: 'demo-tag', name: '示例数据', kind: 'business' }];
      },
    },
    '@/lib/storage-core/experiments': { requireCoreExperimentContext: () => ({ actor: { username: 'owner' } }) },
    '@/lib/storage/prisma': { prisma: {
      demoSession: { findFirst: () => row },
      demoRun: { findMany: () => [run], update: ({ data }: { data: Partial<typeof run> }) => Object.assign(run, data) },
    } },
    '@/lib/skill-workbench/domain': {}, '@/lib/reliability/client-registry': {},
    '@/lib/reliability/command-bus': {}, '@/lib/reliability/control-dispatch': {},
    './skill-asset': {}, './comparison': {}, './suggestions': {},
    '@/lib/diagnosis/presentation': {},
    './state-machine': { parseState }, './types': {}, './readiness': {},
  };
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/demo/coding/service.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: (id: string) => {
    assert.ok(Object.hasOwn(dependencies, id), 'Unexpected dependency: ' + id); return dependencies[id];
  } });
  const api = module.exports as { getDemoSessionView: (user: string, id: string) => Promise<{ runs: Array<{ executionId: string }> }> };
  assert.equal((await api.getDemoSessionView('owner', 'session')).runs[0].executionId, 'collected-execution');
  assert.equal(run.executionId, 'collected-execution');
  assert.deepEqual(tagged, ['/v1/compat/executions/collected-execution/tags']);
  await api.getDemoSessionView('owner', 'session');
  assert.equal(resolved, 1, 'A linked Trace must not be looked up and tagged repeatedly');
});

function receiptFixture(overrides: Record<string, unknown> = {}, executionId?: string) {
  const step = executionId ? 'round1' : 'baseline';
  const run = { id: 'run', sessionId: 'session', user: 'owner', clientId: 'client', commandId: 'command',
    taskId: null, executionId: null, skillVersion: null, step, status: 'pending', acceptanceJson: null };
  const row = { id: 'session', status: 'active', stateJson: JSON.stringify({ ...createInitialState(), currentStep: step, steps: { [step]: { status: 'running' } } }) };
  const command: Record<string, unknown> = { commandId: 'command', user: 'owner', clientId: 'client', action: 'RUN_DEMO_STEP', status: 'SUCCEEDED',
    payloadJson: JSON.stringify({ sessionId: 'session', runId: 'run', step }),
    resultJson: JSON.stringify({ acceptance: { passed: false, passedCount: 1, failedCount: 4 } }), ...overrides };
  const runs = [run];
  const behavior = { rejectSessionWrite: false };
  let writes = 0;
  const dependencies: Record<string, unknown> = {
    'node:crypto': {}, './trace': { demoExecution: async () => executionId ? { id: executionId } : null },
    '@/lib/storage-core/experiments': {},
    '@/lib/storage/prisma': { prisma: {
      demoSession: { findFirst: () => row, update: ({ data }: { data: object }) => {
        if (behavior.rejectSessionWrite) throw Object.assign(new Error('busy'), { status: 503 });
        return Object.assign(row, data);
      } },
      demoRun: { findMany: () => runs, update: ({ data }: { data: object }) => { writes++; return Object.assign(run, data); } },
      reliabilityCommand: { findFirst: ({ where }: { where: { user: string; clientId: string; commandId: string; action: string; status: { in: string[] } } }) => {
        assert.equal(where.user, 'owner'); assert.equal(where.clientId, 'client'); assert.equal(where.commandId, 'command');
        return where.status.in.includes(String(command.status)) && ['user', 'clientId', 'commandId', 'action'].every(key =>
          command[key] === where[key as 'user' | 'clientId' | 'commandId' | 'action']) ? command : null;
      } },
    } },
    '@/lib/skill-workbench/domain': {}, '@/lib/reliability/client-registry': {},
    '@/lib/reliability/command-bus': {}, '@/lib/reliability/control-dispatch': {},
    './skill-asset': {}, './comparison': {}, './suggestions': {}, '@/lib/diagnosis/presentation': {},
    './state-machine': { parseState, transition }, './types': {}, './readiness': {},
  };
  const sandboxModule = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/demo/coding/service.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module: sandboxModule, exports: sandboxModule.exports, Date, require: (id: string) => {
    assert.ok(Object.hasOwn(dependencies, id), 'Unexpected dependency: ' + id); return dependencies[id];
  } });
  return { behavior, runs, api: sandboxModule.exports as Record<string, (user: string, id?: string) => Promise<DemoSessionView>>, run, row, writes: () => writes };
}

test('Demo session reads recover a saved terminal receipt after result synchronization was interrupted', async () => {
  for (const method of ['getCurrentDemoSession', 'getDemoSessionView']) {
    const f = receiptFixture();
    const view = await f.api[method]('owner', 'session');
    assert.equal(view.runs[0].status, 'succeeded');
    assert.equal(view.baseline?.failedCount, 4);
    assert.equal(view.state.steps.baseline.status, 'awaiting_confirmation');
    assert.equal(view.state.currentStep, 'baseline');
    await f.api[method]('owner', 'session');
    assert.equal(f.writes(), 1, 'Settled runs must not replay their receipt on each poll');
  }
  const f = receiptFixture({ status: 'FAILED', errorCode: 'NATIVE_ERROR', errorMessage: 'native failed' });
  const view = await f.api.getCurrentDemoSession('owner');
  assert.equal(view.runs[0].status, 'failed');
  assert.equal(view.state.steps.baseline.status, 'failed');
  assert.equal(view.runs[0].errorCode, 'NATIVE_ERROR');
});

test('Demo recovery also finishes the session transition when the run result was already saved', async () => {
  const f = receiptFixture();
  f.run.status = 'succeeded';
  const view = await f.api.getCurrentDemoSession('owner');
  assert.equal(view.state.steps.baseline?.status, 'awaiting_confirmation');
  assert.equal(view.baseline?.failedCount, 4);
  await f.api.getCurrentDemoSession('owner');
  assert.equal(f.writes(), 1);
});

test('an unavailable session write leaves recovery for the next poll instead of looping', async () => {
  const f = receiptFixture();
  f.behavior.rejectSessionWrite = true;
  const interrupted = await f.api.getCurrentDemoSession('owner');
  assert.equal(interrupted.runs[0].status, 'succeeded');
  assert.equal(interrupted.state.steps.baseline?.status, 'running');
  assert.equal(f.writes(), 1);
  f.behavior.rejectSessionWrite = false;
  const recovered = await f.api.getCurrentDemoSession('owner');
  assert.equal(recovered.state.steps.baseline?.status, 'awaiting_confirmation');
  assert.equal(recovered.baseline?.failedCount, 4);
});

test('a receipt from an older attempt cannot complete a later Demo rerun', async () => {
  const f = receiptFixture();
  f.runs.push({ ...f.run, id: 'later-run', commandId: null as unknown as string });
  const view = await f.api.getCurrentDemoSession('owner');
  assert.equal(view.state.steps.baseline?.status, 'running');
  assert.equal(f.writes(), 0);
});

test('Demo acknowledgement returns without loading result records before execution starts', async () => {
  const f = receiptFixture();
  for (const status of ['RECEIVED', 'RUNNING']) {
    await (f.api.handleDemoCommandReceipt as unknown as (input: { commandId: string; status: string }) => Promise<void>)({ commandId: 'command', status });
  }
  assert.equal(f.writes(), 0);
});

test('Demo recovery requires a terminal command bound to the same owner, client, session, run and step', async () => {
  for (const change of [{ user: 'other' }, { clientId: 'other' }, { commandId: 'other' }, { action: 'OTHER' }, { status: 'RUNNING' },
    ...['sessionId', 'runId', 'step'].map(key => ({ payloadJson: JSON.stringify({ sessionId: 'session', runId: 'run', step: 'baseline', [key]: 'other' }) }))]) {
    const f = receiptFixture(change);
    const view = await f.api.getCurrentDemoSession('owner');
    assert.equal(view.runs[0].status, 'pending', JSON.stringify(change));
    assert.equal(f.writes(), 0);
  }
});

test('Trace indexing can lag a Demo result without hiding unrelated storage failures', async () => {
  let failure: { status: number; code?: string } | null = null;
  const dependencies: Record<string, unknown> = {
    '@/lib/storage-core/compat': {}, '@/lib/storage-core/server': {},
    '@/lib/storage-core/experiments': { getCoreExperimentContext: () => ({}) },
    '@/lib/diagnosis/core-trace': { readAgentDebugExecution: async () => {
      if (failure) throw failure;
      return { execution: { id: 'collected' } };
    } },
  };
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/demo/coding/trace.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: (id: string) => {
    assert.ok(Object.hasOwn(dependencies, id), 'Unexpected dependency: ' + id); return dependencies[id];
  } });
  const api = module.exports as { demoExecution: (ref: { taskId: string }) => Promise<{ id: string } | null> };
  for (const value of [{ status: 409, code: 'TRACE_READ_CHANGED' }, { status: 503, code: 'TRACE_INDEXING' }, { status: 503, code: 'CORE_BUSY' }]) {
    failure = value;
    assert.equal(await api.demoExecution({ taskId: 'native-session' }), null);
  }
  failure = { status: 503 };
  await assert.rejects(api.demoExecution({ taskId: 'native-session' }), error => error === failure);
  failure = null;
  assert.equal((await api.demoExecution({ taskId: 'native-session' }))?.id, 'collected');
});

function cleanupFixture(loadForDeletion?: typeof import('@/lib/demo/coding/service').loadDemoSessionForTraceDeletion) {
  const deleted = new Set<string>();
  const reports = new Map(['root-a', 'child-a', 'root-b', 'unrelated'].map(id => [id, { runId: 'diagnosis-' + id, executionId: id, rootId: id === 'child-a' ? 'root-a' : id, status: 'done' }]));
  const state = { failRoot: '', failExport: 0, resets: 0, authorized: true };
  const deletions: string[] = [];
  const reportDeletes: string[] = [];
  async function loadSession(user: string, id: string) {
    if (!state.authorized || user !== 'owner' || id !== 'session') throw Object.assign(new Error('not owned'), { status: 404 });
    return { runs: [{ taskId: 'root-a', executionId: 'root-a' }, { taskId: 'root-b', executionId: 'root-b' }] };
  }
  const dependencies: Record<string, unknown> = {
    './trace': {
      demoExecution: async ({ taskId }: { taskId: string }) => deleted.has(taskId) ? null : { id: taskId },
      exportAgentDebugTraceBundle: async (id: string) => {
        if (state.failExport) throw Object.assign(new Error('export unavailable'), { status: state.failExport });
        if (deleted.has(id)) throw Object.assign(new Error('missing'), { status: 404 });
        return { rootExecutionId: id, executions: (id === 'root-a' ? [id, 'child-a'] : [id]).map(id => ({ execution: { id } })) };
      },
      demoTraceRequest: async (_path: string, method: string, body: { upload_id: string }) => {
        assert.equal(method, 'DELETE'); const id = body.upload_id;
        if (id === state.failRoot) throw Object.assign(new Error('Core unavailable'), { status: 503 });
        if (deleted.has(id)) throw Object.assign(new Error('missing'), { status: 404 });
        deletions.push(id); deleted.add(id); return { count: id === 'root-a' ? 2 : 1 };
      },
    },
    '@/lib/storage/prisma': { prisma: { demoSession: { update: async () => { state.resets++; } } } },
    '@/lib/diagnosis/runs': {
      history: (_user: string, id: string, includeChildren = false) => [...reports.values()].filter(run => run.executionId === id || includeChildren && run.rootId === id),
      deleteHistoryRuns: (_user: string, ids: string[]) => {
        if ([...reports.values()].some(run => ids.includes(run.runId) && ['queued', 'running', 'stopping'].includes(run.status))) return null;
        for (const [key, run] of reports) if (ids.includes(run.runId)) { reports.delete(key); reportDeletes.push(run.runId); }
        return { deletedRunIds: ids };
      },
    },
    '@/lib/diagnosis/storage': { isActiveRun: (status: string) => ['queued', 'running', 'stopping'].includes(status) },
    './state-machine': { createInitialState },
    './service': {
      loadDemoSessionForTraceDeletion: loadForDeletion ?? loadSession,
      loadDemoSession: loadSession,
      demoError: (code: string, message: string, status: number) => Object.assign(new Error(message), { code, status }),
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/demo/coding/cleanup.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: (id: string) => {
    assert.ok(Object.hasOwn(dependencies, id), id); return dependencies[id];
  } });
  const api = module.exports as { resetDemoSession: typeof import('@/lib/demo/coding/cleanup').resetDemoSession };
  return { api, state, reports, deleted, deletions, reportDeletes };
}

test('confirmed reset deletes a Trace from a saved receipt without a preceding session read', async () => {
  const receipt = receiptFixture({ resultJson: JSON.stringify({ taskId: 'root-a' }) }, 'root-a');
  const loadForDeletion = receipt.api.loadDemoSessionForTraceDeletion as unknown as typeof import('@/lib/demo/coding/service').loadDemoSessionForTraceDeletion;
  const f = cleanupFixture(loadForDeletion);
  assert.equal(receipt.run.status, 'pending');
  assert.equal(receipt.run.taskId, null);
  const result = await f.api.resetDemoSession('owner', 'session', { deleteTraces: true, confirm: true });
  assert.equal(receipt.run.status, 'succeeded');
  assert.equal(receipt.run.taskId, 'root-a');
  assert.equal(result.counts.executions, 2);
  assert.deepEqual(f.deletions, ['root-a']);
  assert.equal(f.state.resets, 1);
});

test('confirmed reset ignores a receipt for a different run in the same session', async () => {
  const receipt = receiptFixture({
    payloadJson: JSON.stringify({ sessionId: 'session', runId: 'other-run', step: 'round1' }),
    resultJson: JSON.stringify({ taskId: 'root-a' }),
  }, 'root-a');
  const loadForDeletion = receipt.api.loadDemoSessionForTraceDeletion as unknown as typeof import('@/lib/demo/coding/service').loadDemoSessionForTraceDeletion;
  const f = cleanupFixture(loadForDeletion);
  const result = await f.api.resetDemoSession('owner', 'session', { deleteTraces: true, confirm: true });
  assert.equal(receipt.run.status, 'pending');
  assert.equal(result.counts.executions, 0);
  assert.deepEqual(f.deletions, []);
});

test('Demo reset keeps traces by default and requires confirmation before deleting anything', async () => {
  const f = cleanupFixture();
  await assert.rejects(f.api.resetDemoSession('owner', 'session', { deleteTraces: true }), { code: 'DEMO_DELETE_CONFIRM_REQUIRED' });
  assert.equal(f.state.resets, 0); assert.equal(f.deletions.length, 0); assert.equal(f.reportDeletes.length, 0);
  await f.api.resetDemoSession('owner', 'session');
  assert.equal(f.state.resets, 1); assert.equal(f.deletions.length, 0); assert.equal(f.reports.size, 4);
});

for (const status of ['queued', 'running', 'stopping']) test(`Demo reset refuses an active child diagnosis (${status}) before deleting any trace`, async () => {
  const f = cleanupFixture(); f.reports.get('child-a')!.status = status;
  await assert.rejects(f.api.resetDemoSession('owner', 'session', { deleteTraces: true, confirm: true }), { code: 'DEMO_DIAGNOSIS_ACTIVE' });
  assert.equal(f.state.resets, 0); assert.equal(f.deletions.length, 0); assert.equal(f.reportDeletes.length, 0);
});

test('Demo deletion only touches session roots and their diagnosis histories', async () => {
  const f = cleanupFixture();
  const result = await f.api.resetDemoSession('owner', 'session', { deleteTraces: true, confirm: true });
  assert.deepEqual(f.deletions, ['root-a', 'root-b']);
  assert.deepEqual([...f.reports.keys()], ['unrelated']);
  assert.equal(result.counts.executions, 3); assert.equal(f.state.resets, 1);
});

test('Demo deletion can resume after a partial Core failure without losing the remaining report', async () => {
  const f = cleanupFixture(); f.state.failRoot = 'root-b';
  await assert.rejects(f.api.resetDemoSession('owner', 'session', { deleteTraces: true, confirm: true }), { status: 503 });
  assert.equal(f.state.resets, 0); assert.equal(f.reports.has('root-b'), true);
  assert.equal(f.reports.has('unrelated'), true);
  f.state.failRoot = '';
  await f.api.resetDemoSession('owner', 'session', { deleteTraces: true, confirm: true });
  assert.deepEqual(f.deletions, ['root-a', 'root-b']);
  assert.deepEqual([...f.reports.keys()], ['unrelated']); assert.equal(f.state.resets, 1);
});

test('a retry clears orphaned child diagnosis history when the Core trace is already gone', async () => {
  const f = cleanupFixture(); f.deleted.add('root-a');
  await f.api.resetDemoSession('owner', 'session', { deleteTraces: true, confirm: true });
  assert.deepEqual([...f.reports.keys()], ['unrelated']);
});

test('Demo deletion propagates ownership and storage errors without resetting or erasing history', async () => {
  for (const status of [403, 503]) {
    const f = cleanupFixture(); f.state.failExport = status;
    await assert.rejects(f.api.resetDemoSession('owner', 'session', { deleteTraces: true, confirm: true }), { status });
    assert.equal(f.state.resets, 0); assert.equal(f.reports.size, 4); assert.equal(f.deletions.length, 0);
  }
  const f = cleanupFixture();
  await assert.rejects(f.api.resetDemoSession('other', 'session', { deleteTraces: true, confirm: true }), { status: 404 });
  assert.equal(f.deletions.length, 0); assert.equal(f.state.resets, 0);
});

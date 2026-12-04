import assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import * as contracts from '../src/lib/diagnosis/contracts';
import * as datasetSnapshot from '../src/lib/engine/experiment/dataset-case-snapshot';
import { readExperimentDatasetCaseBinding, withExperimentDatasetCaseBinding } from '../src/lib/engine/experiment/dataset-case-binding';

test('dataset fingerprints survive binding serialization and preserve meaningful content changes', () => {
  const item = { input: 'question', expectedOutput: 'a\nb', values: { available_tools: [], nested: { b: 2, a: 1 } } };
  const contentHash = datasetSnapshot.datasetCaseContentHash(item);
  const binding = { datasetId: 'dataset', caseId: 'case', contentHash };
  assert.deepEqual(readExperimentDatasetCaseBinding(JSON.parse(JSON.stringify(withExperimentDatasetCaseBinding({}, binding)))), binding);
  assert.equal(contentHash, datasetSnapshot.datasetCaseContentHash({ ...item, values: { nested: { a: 1, b: 2 }, available_tools: [] } }));
  assert.notEqual(contentHash, datasetSnapshot.datasetCaseContentHash({ ...item, expectedOutput: 'a b' }));
  assert.equal(datasetSnapshot.matchesLegacyDatasetText('a\n b', 'a\nb'), false);
});

function fixture(options: { score?: number; mutateSource?: boolean; mutateDataset?: boolean; humanScore?: number; evaluatorChanged?: boolean; storedAnswer?: string; datasetAnswer?: string; fingerprint?: boolean } = {}) {
  const config = { datasetId: 'dataset', caseIds: ['input'], executionTarget: { workerId: 'worker', model: 'model', timeoutSeconds: 60 }, coreAssets: { releases: { dataset: 'sealed-dataset' } } };
  const source: any = { id: 'source', user: 'owner', name: 'source experiment', type: 'single', status: 'done', deletedAt: null, configSnapshotJson: JSON.stringify(config), evaluatorIdsJson: JSON.stringify(options.evaluatorChanged ? ['different'] : ['metric']), evaluatorConfigsJson: '{}' };
  const original: any[] = [{ id: 'case', input: 'question', datasetInput: 'question', referenceOutput: 'expected', actualOutput: 'answer', executionId: 'trace', caseValuesJson: '{"__agentInsightDatasetCase":{"caseId":"input"}}', results: [{ id: 'result', evaluatorId: 'metric', status: 'done', score: 80, humanScore: options.humanScore ?? null, updatedAt: new Date(0).toISOString() }] }];
  original[0].referenceOutput = options.storedAnswer ?? 'expected';
  const dataset = { cases: [{ id: 'input', input: 'question', expectedOutput: options.datasetAnswer ?? 'expected', values: {} as Record<string, unknown> }] };
  if (options.fingerprint) original[0].caseValuesJson = JSON.stringify({ __agentInsightDatasetCase: { datasetId: 'dataset', caseId: 'input', contentHash: datasetSnapshot.datasetCaseContentHash(dataset.cases[0]) } });
  const frozen = { case: { ...original[0] }, execution: { id: 'trace' }, experiment: { config, evaluatorConfigs: {}, evaluatorIds: ['metric'] }, results: [{ id: 'result', updatedAt: new Date(0).toISOString() }] };
  const record: any = { id: 'record', user: 'owner', skillName: 'skill', baseVersion: 1, sourceRefsJson: '[{"type":"diagnosis","id":"run"}]', candidateContentHash: 'candidate', status: 'pending_retest' };
  const calls: any[] = [];
  const state = { record: { ...record }, experiment: null as any };
  const db: any = {
    skillOptimizationRecord: {
      update: async ({ data }: any) => Object.assign(state.record, data),
      updateMany: async ({ where, data }: any) => {
        const matches = Object.entries(where).every(([key, value]) => state.record[key] === value);
        if (matches) Object.assign(state.record, data);
        return { count: matches ? 1 : 0 };
      },
    },
  };
  const context = {
    actor: { username: 'owner', workspace: 'workspace', principal: 'owner-principal' },
    request: new Request('http://localhost/api/diagnosis/run/retest'),
    operationKey: 'test-retest',
    async rpc(action: string, payload: any) {
      switch (action) {
        case 'read':
          assert.equal(payload.experiment_id, 'source');
          return { experiment: { ...source, cases: structuredClone(original) } };
        case 'create':
          state.experiment = { ...payload.experiment, id: 'retest', status: 'draft' };
          return { experiment: state.experiment };
        case 'reconcile':
        case 'cancel':
          assert.equal(payload.experiment_id, state.experiment.id);
          state.experiment.status = action === 'reconcile' ? 'done' : 'cancelled';
          return { experiment: state.experiment };
        default:
          throw new Error(`Unexpected experiment operation: ${action}`);
      }
    },
  };
  const dependencies: Record<string, unknown> = {
    '@/lib/diagnosis/core-run': { AGENT_DEBUG_GENERATOR: 'agent-debug-diagnosis:report' },
    'node:crypto': crypto,
    '@/lib/storage/server-config': {},
    '@/lib/storage/prisma': { prismaRaw: db },
    '@/lib/engine/experiment/trace-generation': { generateExperimentTraces: async (args: any) => {
      calls.push(args);
      if (options.mutateSource) original[0].results[0].updatedAt = new Date(1000).toISOString();
      if (options.mutateDataset) dataset.cases[0].expectedOutput = 'changed during retest';
      return { readyCaseIds: [args.cases[0].caseId] };
    } },
    '@/lib/engine/experiment/run-experiment': { evaluateEvalExperimentCase: async () => [{ evaluatorId: 'metric', status: 'done', score: options.score ?? 90, verdict: 'pass' }] },
    '@/lib/engine/experiment/dataset-case-snapshot': datasetSnapshot,
    '@/lib/diagnosis/contracts': contracts,
    './frozen-model': {},
    './experiment-assets': {},
    './experiments': {
      requireCoreExperimentContext: () => context,
      runWithCoreExperimentContext: (_: unknown, run: () => unknown) => run(),
    },
    './diagnosis-consumer': {
      readCoreDiagnosis: async (id: string) => {
        assert.equal(id, 'run');
        return { id, status: 'done', generator: 'agent-debug-diagnosis:report', report: { schema: 'agent-debug', artifacts: {} }, experiment_id: 'source', case_id: 'case', source_model_selection_consistent: true, input_hash: 'diagnosis-input', snapshot: frozen };
      },
      verifyCoreDiagnosisSource: async () => ({ historical_origin: false }),
    },
    './datasets': {
      withCoreDatasets: (_: Request, run: () => unknown) => run(),
      coreDatasetRequest: async (action: string, payload: { dataset_id: string; version: string }) => {
        assert.equal(action, 'get');
        assert.equal(payload.dataset_id, 'dataset');
        assert.equal(payload.version, 'sealed-dataset');
        return { dataset: structuredClone(dataset) };
      },
    },
  };
  const compiled = ts.transpileModule(fs.readFileSync('src/lib/storage-core/diagnosis-retest.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const fakeModule = { exports: {} as any };
  vm.runInNewContext(compiled, { exports: fakeModule.exports, module, AbortController, require: (name: string) => {
    if (!(name in dependencies)) throw new Error('Unexpected dependency: ' + name);
    return dependencies[name];
  } });
  return { run: () => fakeModule.exports.retestCoreDiagnosisCase(record, source, { 'SKILL.md': 'candidate' }), state, calls, original, dataset };
}

test('legacy flattened answers can be retested without rewriting the baseline', async () => {
  const f = fixture({ storedAnswer: 'first second', datasetAnswer: 'first\nsecond' });
  assert.equal((await f.run()).passed, true);
  assert.equal(f.state.experiment.cases[0].referenceOutput, 'first second');
});

test('dataset changes during execution invalidate an otherwise passing retest', async () => {
  const f = fixture({ fingerprint: true, mutateDataset: true });
  await assert.rejects(f.run(), /复测期间来源数据集发生变化/);
  assert.equal(f.state.record.status, 'retest_failed');
  assert.equal(f.state.experiment.status, 'cancelled');
});

test('fingerprinted cases retain exact answers and reject changed context or whitespace', async () => {
  const valid = fixture({ fingerprint: true, storedAnswer: 'first\nsecond', datasetAnswer: 'first\nsecond' });
  assert.equal((await valid.run()).passed, true);
  for (const change of ['context', 'format']) {
    const f = fixture({ fingerprint: true });
    if (change === 'context') f.dataset.cases[0].values = { available_tools: [] };
    else f.dataset.cases[0].expectedOutput = 'expected\n';
    await assert.rejects(f.run(), /评估上下文|预期答案/);
    assert.equal(f.calls.length, 0);
  }
});

test('source mismatches fail with specific reasons before execution', async () => {
  const changes: Array<[(f: ReturnType<typeof fixture>) => void, RegExp]> = [
    [f => { f.dataset.cases[0].expectedOutput = 'different'; }, /预期答案内容/],
    [f => { f.dataset.cases[0].input = 'different'; }, /任务输入/],
    [f => { f.dataset.cases.length = 0; }, /Case 已删除/],
    [f => { f.original.push({ ...f.original[0] }); }, /绑定不唯一/],
    [f => { f.original[0].executionId = null; }, /Trace 缺失/],
    [f => { f.original[0].referenceOutput = 'changed after diagnosis'; }, /诊断后预期答案/],
  ];
  for (const [change, reason] of changes) {
    const f = fixture(); change(f);
    await assert.rejects(f.run(), reason);
    assert.equal(f.calls.length, 0);
  }
});

test('diagnosis retest uses the original worker, model and cases before allowing publication', async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.passed, true);
  assert.equal(f.state.record.status, 'retest_passed');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].workerId, 'worker');
  assert.equal(f.calls[0].model, 'model');
  assert.equal(f.calls[0].cases[0].input, 'question');
  assert.equal(f.calls[0].skillExecution.skill.files['SKILL.md'], 'candidate');
  assert.equal(f.original[0].results[0].score, 80);
  assert.equal(f.state.experiment.sourceExperimentId, 'source');
});

test('a regression cannot pass the diagnosis candidate gate', async () => {
  const f = fixture({ score: 70 });
  const result = await f.run();
  assert.equal(result.passed, false);
  assert.equal(f.state.record.status, 'retest_failed');
});

test('changed source evidence invalidates an otherwise passing retest', async () => {
  const f = fixture({ mutateSource: true });
  await assert.rejects(f.run(), /来源证据发生变化/);
  assert.equal(f.state.record.status, 'retest_failed');
  assert.equal(f.state.experiment.status, 'cancelled');
});

test('human corrections and evaluator changes require review before running the candidate', async () => {
  for (const options of [{ humanScore: 95 }, { evaluatorChanged: true }]) {
    const f = fixture(options);
    await assert.rejects(f.run(), /人工复核|评估器配置发生变化/);
    assert.equal(f.calls.length, 0);
    assert.equal(f.state.record.status, 'pending_retest');
  }
});

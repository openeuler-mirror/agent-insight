import { createCaseDiagnosisTasks, createExperimentCaseDiagnosis } from '../../../../packages/core/diagnosis/application/experiment-case-diagnosis';
import { caseDiagnosisRequest } from '../../../../packages/core/diagnosis/validation/diagnosis-input';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiagnosisModel, registeredDiagnosisBinding } from '../../../../packages/core/diagnosis/adapters/diagnosis-model';
import type { RegisteredModels } from '../../../../packages/core/diagnosis/interfaces/internal/registered-models';
import type { AgentTaskRuntime } from '../../../../packages/core/foundation/agent-runtime/interfaces/agent-runtime';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const capabilities = () => ({ workspace: false, maximumTimeoutMs: 180_000 });
const owner = { projectId: 'demo', principalId: 'owner', requestId: 'request' };

test('diagnosis binds the same configured runtime without consulting platform model registration',async()=>{
 const runtime:AgentTaskRuntime={key:'opencode',version:'1',modelBinding:'opencode-config:fixture',capabilities, async run(){throw Error('Selection must not execute');}};
 assert.equal(await createDiagnosisModel({runtime}).select(owner),runtime.modelBinding);
});
test('the selected runtime binding changes with the provider snapshot',async()=>{
 const runtime:AgentTaskRuntime={key:'opencode',version:'1',modelBinding:'opencode-config:first',capabilities, async run(){throw Error('unused');}};
 assert.notEqual(await createDiagnosisModel({runtime}).select(owner),await createDiagnosisModel({runtime:{...runtime,modelBinding:'opencode-config:second'}}).select(owner));
});
test('a replacement runtime can supply its existing identity without model-registry credentials',async()=>{
 const runtime:AgentTaskRuntime={key:'replacement',version:'3',capabilities, async run(){throw Error('unused');}};
 assert.equal(await createDiagnosisModel({runtime}).select(owner),'runtime:replacement:3');
});
test('diagnosis reports an unconfigured runtime through its domain error',async()=>{
 await assert.rejects(createDiagnosisModel({}).select(owner),e=>e instanceof ApplicationError&&e.definition.code==='DIAGNOSIS_MODEL_REQUIRED');
});

test('a registered model runs under its submitting account and retains its binding after an active-model switch', async () => {
  let activeConfigId: string | null = 'first';
  const revision = 'a'.repeat(64);
  const models: RegisteredModels = {
    async readSettings() { return { configs: [], activeConfigId, searchProvider: 'none', searchCredentialConfigured: false }; },
    async bindModel(context, id) { assert.equal(context.principalId, owner.principalId); return { configId: id!, revision }; },
    async forwardBoundRequest() { throw Error('Model selection must not execute'); },
  };
  const fallback: AgentTaskRuntime = { key: 'legacy', version: '1', capabilities, async run() { throw Error('unexpected'); } };
  const model = createDiagnosisModel({ models, runtime: fallback });
  const bound = await model.select(owner);
  activeConfigId = 'second';
  assert.deepEqual(registeredDiagnosisBinding(bound), { configId: 'first', revision });
  assert.notEqual(await model.select(owner), bound);
  activeConfigId = null;
  assert.equal(await model.select(owner), 'runtime:legacy:1');
  await assert.rejects(createDiagnosisModel({ models }).select(owner), error => error instanceof ApplicationError && error.definition.code === 'DIAGNOSIS_MODEL_REQUIRED');
});

const context = { projectId: 'default', principalId: 'owner', requestId: 'req' };

test('diagnosis binds a registered model for the calling account or a fixed runtime',async()=>{
 const runtime:AgentTaskRuntime={key:'opencode',version:'1',modelBinding:'opencode-config:fixture',capabilities, async run(){throw Error('Selection must not execute');}};
 assert.equal(await createDiagnosisModel({runtime}).select(context),runtime.modelBinding);
 const registered = createDiagnosisModel({runtime:{...runtime, async bindRuntimeModel(scope){
   return scope.principalId === context.principalId ? 'opencode-registry:snapshot' : undefined;
 }}});
 assert.equal(await registered.select(context), 'opencode-registry:snapshot');
 await assert.rejects(registered.select({...context, principalId:'other'}),e=>e instanceof ApplicationError&&e.definition.code==='DIAGNOSIS_MODEL_REQUIRED');
});

test('case review falls back only for a frozen team rubric and missing model', async () => {
  const fallback = { key: 'team-evidence', version: '1' };
  const error = new ApplicationError({ code: 'DIAGNOSIS_MODEL_REQUIRED', category: 'unavailable', safeMessage: 'model', retryable: false });
  const evidence = [{ traceId: 't', artifact: { id: 'a', revision: '1', digest: 'd' } }];
  const result = { id: 'r', evaluator: 'preset-team-checks', version: '1.0.0', score: 0 };
  const snapshot = { experimentId: 'e', caseId: 'c', traceId: 't', inputHash: 'hash', interactionCount: 1, input: 'task',
    actualOutput: 'output', referenceOutput: null, results: [result] };
  const tasks = createCaseDiagnosisTasks({
    async startSourceRun(_ctx, input, key, origin) {
      if (!input.analyzer) throw error;
      assert.deepEqual(input.analyzer, fallback);
      assert.equal(key, 'key');
      assert.deepEqual(origin.contexts[0].value, snapshot);
      return { id: 'run' };
    },
    async getRun() { return { state: 'queued' }; },
  } as Parameters<typeof createCaseDiagnosisTasks>[0], fallback);
  const start = (s = snapshot) => tasks.startCaseRun(owner, { evidence }, 'key', s);
  assert.deepEqual(await start(), { id: 'run', state: 'queued' });
  await assert.rejects(start({ ...snapshot, traceId: 'other' }), error);
  await assert.rejects(start({ ...snapshot, results: [result, { ...result, evaluator: 'quality' }] }), error);
  await assert.rejects(start({ ...snapshot, results: [{ ...result, version: '2' }] }), error);
});

test('explicit team review accepts only frozen supported case scores and separates replay identities', async () => {
  const context = { ...owner, workspaceId: owner.projectId };
  const trace = { traceId: 't', revision: 'r', interactionCount: 1, artifact: { id: 'a', revision: '1', digest: 'd' } };
  const selected: unknown[] = [], digests: string[] = [];
  const tasks = createCaseDiagnosisTasks({
    async startSourceRun(_ctx, input, _key, origin) {
      selected.push(input.analyzer);
      digests.push(origin.digest);
      return { id: 'run' };
    },
    async findSourceRun() { return undefined; },
    async getRun() { return { state: 'queued' }; },
    async checkCapability() { return { available: true, missingEvidence: [] }; },
  } as Parameters<typeof createCaseDiagnosisTasks>[0]);
  let pinned = true, evaluator = 'preset-team-checks';
  const api = createExperimentCaseDiagnosis({
    async readCases() {
      return { id: 'e', name: 'Team', cases: [{ id: 'c', input: 'test', traceId: 't', traceRevision: 'r' }],
        results: [{ caseId: 'c', id: 'item', score: 0, evaluator: { key: evaluator, version: '1.0.0' } }] };
    },
    async readPinnedCaseTrace() { return pinned ? trace : undefined; },
  } as Parameters<typeof createExperimentCaseDiagnosis>[0], { async getTraceDetail() { return undefined; } }, tasks);
  const { inputHash } = await api.preview(context, 'e', 'c', ['item']);
  const body = { expectedInputHash: inputHash, resultIds: ['item'], background: true };
  assert.throws(() => caseDiagnosisRequest({ ...body, review: 'other' }, 'key'));
  const start = async (review?: string) => {
    const req = caseDiagnosisRequest({ ...body, review }, 'key');
    assert.equal(req.kind, 'start');
    return api.start(context, 'e', 'c', req.input);
  };
  await start();
  await start('team-evidence');
  assert.deepEqual(selected, [undefined, { key: 'team-evidence', version: '1' }]);
  assert.notEqual(digests[0], digests[1]);
  evaluator = 'unrelated';
  await assert.rejects(start('team-evidence'), /frozen team scores/);
  evaluator = 'preset-team-checks';
  pinned = false;
  await assert.rejects(start('team-evidence'), /frozen team scores/);
  assert.equal(selected.length, 2);
});

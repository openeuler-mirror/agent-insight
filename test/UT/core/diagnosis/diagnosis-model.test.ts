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

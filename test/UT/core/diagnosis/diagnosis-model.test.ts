import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRegisteredDiagnosisRuntime } from '../../../../apps/server/src/bootstrap/diagnosis';
import type { RegisteredModels } from '../../../../packages/core/diagnosis/interfaces/internal/registered-models';
import { createDiagnosisModel } from '../../../../packages/core/diagnosis/adapters/diagnosis-model';
import type { AgentRuntimeProvider } from '../../../../packages/core/foundation/agent-runtime';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const owner = { projectId: 'demo', principalId: 'owner', requestId: 'request' };

test('diagnosis binds the same configured runtime without consulting platform model registration',async()=>{
 const runtime:AgentRuntimeProvider={key:'opencode',version:'1',modelBinding:'opencode-config:fixture',async run(){throw Error('Selection must not execute');}};
 assert.equal(await createDiagnosisModel({runtime}).select(owner),runtime.modelBinding);
});
test('the selected runtime binding changes with the provider snapshot',async()=>{
 const runtime:AgentRuntimeProvider={key:'opencode',version:'1',modelBinding:'opencode-config:first',async run(){throw Error('unused');}};
 assert.notEqual(await createDiagnosisModel({runtime}).select(owner),await createDiagnosisModel({runtime:{...runtime,modelBinding:'opencode-config:second'}}).select(owner));
});
test('a replacement runtime can supply its existing identity without model-registry credentials',async()=>{
 const runtime:AgentRuntimeProvider={key:'replacement',version:'3',async run(){throw Error('unused');}};
 assert.equal(await createDiagnosisModel({runtime}).select(owner),'runtime:replacement:3');
});
test('diagnosis reports an unconfigured runtime through its domain error',async()=>{
 await assert.rejects(createDiagnosisModel({}).select(owner),e=>e instanceof ApplicationError&&e.definition.code==='DIAGNOSIS_MODEL_REQUIRED');
});

test('a registered model runs under its submitting account and retains its binding after an active-model switch', async () => {
  let activeConfigId: string | null = 'first';
  const revision = 'a'.repeat(64);
  let calls = 0;
  const models: RegisteredModels = {
    async readSettings() { return { configs: [], activeConfigId, searchProvider: 'none', searchCredentialConfigured: false }; },
    async bindModel(context, id) { assert.equal(context.principalId, owner.principalId); return { configId: id!, revision }; },
    async completeBoundText(context, binding, prompt) {
      assert.equal(context.principalId, owner.principalId);
      assert.deepEqual(binding, { configId: 'first', revision });
      if (++calls === 1) return '{"tool":"calculate","source":"2+2"}';
      assert.match(prompt, /"output":"4"/);
      return '{"tool":"verify"}';
    },
  };
  const fallback: AgentRuntimeProvider = { key: 'legacy', version: '1', async run() { throw Error('unexpected'); } };
  const model = createDiagnosisModel({ models, runtime: fallback });
  const bound = await model.select(owner);
  activeConfigId = 'second';
  const runtime = createRegisteredDiagnosisRuntime(models, { log() {} }, 'test');
  const result = await runtime.run(owner, { agentKey: runtime.key, model: bound, prompt: 'Inspect the trace',
    tools: [{ name: 'verify', description: 'Verify the findings', async invoke() { return { output: 'ok', completed: true }; } }] });
  assert.equal(result.text, 'verified');
  assert.equal(calls, 2);
  assert.notEqual(await model.select(owner), bound);
  activeConfigId = null;
  assert.equal(await model.select(owner), 'runtime:legacy:1');
  await assert.rejects(createDiagnosisModel({ models }).select(owner), error => error instanceof ApplicationError && error.definition.code === 'DIAGNOSIS_MODEL_REQUIRED');
});

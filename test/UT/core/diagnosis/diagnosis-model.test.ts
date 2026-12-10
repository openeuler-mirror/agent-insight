import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiagnosisModel } from '../../../../packages/core/diagnosis/adapters/diagnosis-model';
import type { AgentRuntimeProvider } from '../../../../packages/core/foundation/agent-runtime';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

test('diagnosis binds the same configured runtime without consulting platform model registration',async()=>{
 const runtime:AgentRuntimeProvider={key:'opencode',version:'1',modelBinding:'opencode-config:fixture',async run(){throw Error('Selection must not execute');}};
 assert.equal(await createDiagnosisModel({runtime}).select(),runtime.modelBinding);
});
test('the selected runtime binding changes with the provider snapshot',async()=>{
 const runtime:AgentRuntimeProvider={key:'opencode',version:'1',modelBinding:'opencode-config:first',async run(){throw Error('unused');}};
 assert.notEqual(await createDiagnosisModel({runtime}).select(),await createDiagnosisModel({runtime:{...runtime,modelBinding:'opencode-config:second'}}).select());
});
test('a replacement runtime can supply its existing identity without model-registry credentials',async()=>{
 const runtime:AgentRuntimeProvider={key:'replacement',version:'3',async run(){throw Error('unused');}};
 assert.equal(await createDiagnosisModel({runtime}).select(),'runtime:replacement:3');
});
test('diagnosis reports an unconfigured runtime through its domain error',async()=>{
 await assert.rejects(createDiagnosisModel({}).select(),e=>e instanceof ApplicationError&&e.definition.code==='DIAGNOSIS_MODEL_REQUIRED');
});

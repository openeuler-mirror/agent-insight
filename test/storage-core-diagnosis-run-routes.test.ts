import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
function load(path:string){const module={exports:{}};let scoped=false;let legacy=0;let core=0;vm.runInNewContext(ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,console,Response,require:(name:string)=>{
 if(name.endsWith('/http'))return {diagnosisRequestResponse:async(_r:Request,fn:Function)=>{scoped=true;return Response.json(await fn());},diagnosisResponse:async(fn:Function)=>Response.json(await fn()),diagnosisUser:async()=>{assert.equal(scoped,true);return 'trusted';}};
 if(name.endsWith('/mode'))return {isStorageCoreEnabled:()=>true};
 if(name.endsWith('/core-run'))return {AGENT_DEBUG_GENERATOR:'agent-debug-diagnosis:report'};
 if(name.endsWith('diagnosis-consumer'))return {listCoreDiagnoses:async()=>{core++;return [{id:'run',status:'done',generator:'legacy'},{id:'diagnosis',status:'done',generator:'agent-debug-diagnosis:report'}];}};
 if(name.endsWith('/prisma'))return {prismaRaw:{diagnosisRun:{findMany:async()=>{legacy++;return [];}}}};
 if(name.endsWith('/service'))return {getDiagnosis:async()=>{assert.equal(scoped,true);return {id:'run'};}};
 return {};
 }});return {api:module.exports as Record<string,Function>,counts:()=>({core,legacy})};}
test('Case diagnosis list exposes only current fault diagnosis runs',async()=>{const f=load('src/app/api/experiments/[id]/cases/[caseId]/diagnoses/route.ts');const response=await f.api.GET(new Request('http://localhost/api/experiments/e/cases/c/diagnoses'),{params:Promise.resolve({id:'e',caseId:'c'})});assert.equal(response.status,200);assert.deepEqual(await response.json(),{runs:[{id:'diagnosis',status:'done',href:'/agent-debug?runId=diagnosis'}]});assert.deepEqual(f.counts(),{core:1,legacy:0});});

test('diagnosed trace filtering counts only active or completed current diagnoses', async () => {
  const exports: { listDiagnosedExecutionIds?: () => Promise<string[]> } = {};
  const rows = [
    { execution_id: 'old', generator: 'legacy', status: 'done' },
    ...['done', 'pending', 'queued', 'running', 'failed', 'cancelled'].map(status => ({
      execution_id: status, generator: 'agent-debug-diagnosis:report', status,
    })),
    { execution_id: 'done', generator: 'agent-debug-diagnosis:report', status: 'done' },
  ];
  const source = ts.transpileModule(readFileSync('src/lib/diagnosis/core-run.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, { exports, require: (name: string) => name.endsWith('diagnosis-consumer') ? {
    diagnosisCoreRequest: async (action: string) => { assert.equal(action, 'list'); return rows; },
  } : {} });
  assert.deepEqual(Array.from(await exports.listDiagnosedExecutionIds!()), ['done', 'pending', 'queued', 'running']);
});

test('Case preview binds a portable bundle to the stable Core source instead of comparing display enrichment', async () => {
  const { evaluationPreview } = await import('../src/lib/diagnosis/input');
  const { contentHash, DiagnosisError } = await import('../src/lib/diagnosis/contracts');
  const raw = [{ role: 'assistant', content: 'original answer' }];
  const snapshot: any = {
    schemaVersion: 1, execution: { id: 'execution', framework: 'opencode' }, skills: [],
    case: { id: 'case', input: 'task', actualOutput: 'original answer' },
    interactions: [{ ...raw[0], spanId: 'span', _interactionIndex: 0, _payloadDeferred: false,
      _payloadVersion: 'a'.repeat(64), trace_kind: 'llm', usage: { missing_context: true } }],
  };
  const bundle: any = { format: 'agent-insight.trace-bundle', rootExecutionId: 'execution', exportedAt: 'now',
    executions: [{ execution: { id: 'execution' }, session: { interactions: raw } }] };
  let changed = false;
  const calls: any[] = [];
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/diagnosis/core-run.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, require: (name: string) => {
    if (name.endsWith('/contracts')) return { contentHash, DiagnosisError };
    if (name === './input') return { evaluationPreview };
    if (name === './core-trace') return { exportAgentDebugTraceBundle: async () => bundle };
    if (name.endsWith('diagnosis-consumer')) return {
      freezeCoreDiagnosisAssets: async () => ({ frozen_skills: [], model_selection: null }),
      diagnosisCoreRequest: async (action: string, body: any) => {
        assert.equal(action, 'preview'); calls.push(body);
        return { input_hash: body.bundle_hash ? 'bound-hash' : 'initial-hash',
          snapshot: changed && body.bundle_hash ? { ...snapshot, case: { ...snapshot.case, actualOutput: 'changed' } } : snapshot };
      },
    };
    return {};
  } });
  const api = module.exports as { prepareAgentDebugEvaluation: (experiment: string, id: string, results: string[]) => Promise<any> };
  const prepared = await api.prepareAgentDebugEvaluation('experiment', 'case', ['result']);
  assert.equal(prepared.preview.inputHash, 'bound-hash');
  assert.equal(prepared.preview.snapshot.interactionCount, 1);
  assert.equal(prepared.preview.snapshot.interactions, undefined);
  assert.equal(calls[1].bundle_hash, contentHash({ ...bundle, exportedAt: undefined }));
  changed = true;
  await assert.rejects(api.prepareAgentDebugEvaluation('experiment', 'case', ['result']), /评测或执行已变化/);
  await assert.rejects(async () => evaluationPreview(snapshot, { ...bundle, executions: [] }), /执行轨迹已变化/);
});

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { composeDiagnosis, composeDiagnosisPlugins, selectDefaultDiagnosisAnalyzer } from '../../../../../apps/server/src/bootstrap/diagnosis';
import { executionProjection } from '../../../../../packages/core/observation/application/indexed-observation';
import { createDiagnosisPluginRegistry } from '../../../../../extensions/diagnosis/analyzers/registry';
const options={logger:{log(){}},instanceId:'test',runtime:{key:'fixture',version:'1',async run(){return {text:'',artifacts:[]};}}};
test('bootstrap loads the pinned diagnosis factory from its registered entry',()=>{
  const analyzer=composeDiagnosisPlugins({...options,identify:executionProjection.identify}).list()[0];assert.ok(analyzer);assert.equal(analyzer.ref.key,'diagnosis');assert.equal(analyzer.ref.version,'2');
  assert.deepEqual(analyzer.requiredEvidence,['trace']);assert.match(analyzer.digest,/^[a-f0-9]{64}$/);
});
test('duplicate and out-of-directory analyzer registrations fail during composition',async t=>{
  const root=await mkdtemp(join(tmpdir(),'diagnosis-registry-'));t.after(()=>rm(root,{recursive:true,force:true}));const path=join(root,'registry.json');
  const entry={key:'diagnosis',entry:'diagnosis/index.ts',factory:'createTraceDiagnosisAnalyzer'};
  for(const registry of [[entry,entry],[{...entry,entry:'../foreign/index.ts'}]]) {
    await writeFile(path,JSON.stringify(registry));assert.throws(()=>composeDiagnosisPlugins({...options,identify:executionProjection.identify},path));
  }
});

test('production registers Trace and artifact strategies and reserves one implementation per plugin name',()=>{
  const registry=composeDiagnosisPlugins({...options,identify:executionProjection.identify});
  assert.deepEqual(registry.list().map(plugin=>plugin.ref.key),['diagnosis','artifact-diagnosis','team-evidence']);
  assert.equal(registry.get({key:'trace-integrity',version:'1'}),undefined);
  const descriptor=registry.list()[0];
  const plugin=registry.get(descriptor.ref)!;
  assert.throws(()=>createDiagnosisPluginRegistry([plugin,{...plugin,descriptor:{...descriptor,ref:{...descriptor.ref,version:'next'}}}]));
});

test('the only registered scheme becomes the default without requiring a particular built-in factory',async t=>{
  const root=await mkdtemp(join(tmpdir(),'diagnosis-optional-registry-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'registry.json');await writeFile(path,'[]');
  assert.deepEqual(composeDiagnosisPlugins({...options,identify:executionProjection.identify},path).list(),[]);
  const current=composeDiagnosisPlugins({...options,identify:executionProjection.identify}).list()[0];
  const future={...current,ref:{key:'future-diagnosis',version:'1'}};
  const plugin={descriptor:future,async analyze(){throw new Error('unused');}};
  const registry=createDiagnosisPluginRegistry([plugin]);
  assert.deepEqual(selectDefaultDiagnosisAnalyzer(registry),future.ref);
  assert.throws(()=>selectDefaultDiagnosisAnalyzer(registry,'missing'));
  assert.throws(()=>selectDefaultDiagnosisAnalyzer(createDiagnosisPluginRegistry([plugin,{...plugin,descriptor:{...future,ref:{key:'another-scheme',version:'1'}}}])));
});

test('registered model routing restores the same historical team links for detail and optimization lists', async () => {
  const descriptor = composeDiagnosisPlugins({ ...options, identify: executionProjection.identify }).list()[0];
  const traceId = 'trace', skill = { name: 'dispatch', version: 1, digest: 'sha256:' + 'a'.repeat(64) };
  const evidence = [{ traceId, artifact: { id: 'source', revision: '1', digest: skill.digest } }];
  const row = { name: skill.name, baseline: skill, agent: 'team-leader', leader: true, traceId,
    executionSpanId: 'leader', subjectId: 'team', spanId: 'skill-load', checks: [] };
  const stored = { summary: 'one fault', report: { ...descriptor.report, sections: [], payload: { teamSkills: [row] } },
    findings: [{ code: '2:custom.rule', correctionGuidance: 'fix dispatch', explanation: 'wrong rule', evidence }] };
  const data = new Map([
    ['trajectory', Buffer.from(JSON.stringify({ events: [{ event_id: 'e', step_index: 1,
      meta: { source_refs: [{ executionId: 'trace:leader', spanId: row.spanId }] } }] }))],
    ['output', Buffer.from(JSON.stringify([{ step_index: 2, fm_list: [{ fm_type: 'custom.rule', name: 'wrong rule',
      evidence: [{ event_id: 'e', quote: 'rule' }], development: { manifestation: { event_id: 'm' },
        root_cause: { step_index: 1, event_id: 'e', note: 'bad rule' } },
      fix: { actions: [{ dimension: 'skill', action: 'fix dispatch' }] } }] }]))],
  ]);
  const artifacts = Object.fromEntries([...data].map(([id, b]) => [id, { visibility: 'final', artifact: { id, sizeBytes: b.length } }]));
  const binding = { descriptor: { ...descriptor, digest: '0'.repeat(64) } };
  const job = { id: 'diagnosis-run-legacy', status: 'done', input: { binding, submission: { evidence } },
    result: { findings: stored.findings, protocol: { binding, input: {}, stages: [], artifacts, result: stored } } };
  const { runs } = composeDiagnosis({ ...options, models: {}, registeredRuntime: options.runtime, projection: executionProjection,
    records: { async job() { return job; }, async listDiagnosisRuns() { return [job]; } },
    artifacts: { async *read(_ctx: unknown, ref: { id: string }) { yield data.get(ref.id)!; } },
  } as unknown as Parameters<typeof composeDiagnosis>[0]);
  const ctx = { projectId: 'test', workspaceId: 'test', requestId: 'test' };
  const detail = await runs.getRun(ctx, job.id);
  assert.deepEqual(detail.capabilities?.skillOptimization.eligibleFindings, [1]);
  assert.equal(detail.findings?.[1].skill?.name, 'dispatch');
  assert.deepEqual((await runs.listRuns(ctx, {})).items[0].findings, detail.findings);
  assert.equal(job.result.findings.length, 1);
  data.clear();
  assert.deepEqual((await runs.getRun(ctx, job.id)).findings, stored.findings, 'absent legacy artifacts do not hide the report');
});

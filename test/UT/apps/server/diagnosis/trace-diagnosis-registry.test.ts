import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { composeDiagnosisPlugins, selectDefaultDiagnosisAnalyzer } from '../../../../../apps/server/src/bootstrap/diagnosis';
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

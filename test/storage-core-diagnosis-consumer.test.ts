import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
function load(){let core:any;try{core=readFileSync('src/lib/storage-core/diagnosis-consumer.ts','utf8');}catch{return {api:{} as Record<string,Function>,calls:[] as any[]};}const module={exports:{}};const calls:any[]=[];const context={actor:{token:'private',workspace:'w',principal:'principal',username:'trusted'},operationKey:'key',options:{},request:new Request('http://localhost/api/agent-debug/runs')};const snapshot={schemaVersion:1,experiment:{id:'exp'},case:{id:'case'},execution:{id:'execution'},results:[{id:'result'}],skills:[],interactions:[{content:'frozen'}],traceHash:'h'};const envelope={id:'run',status:'done',snapshot,input_hash:'a'.repeat(64),source_fingerprint:'b'.repeat(64),report:{findings:[],issues:[]},createdAt:'2026-11-14T00:00:00Z',execution_id:'execution'};
 vm.runInNewContext(ts.transpileModule(core,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,console,structuredClone,fetch,setTimeout,Response,Request,URLSearchParams,Buffer,WeakMap,Map,Set,Date,JSON,process:{env:{}},require:(name:string)=>{
 if(name==='node:crypto')return {randomUUID:()=> 'generated-key'};
 if(name.endsWith('/experiments'))return {requireCoreExperimentContext:()=>context};
 if(name.endsWith('/server'))return {requestCore:async(url:string,opts:any)=>{const body=JSON.parse(opts.body);calls.push({url,body,token:opts.token,headers:opts.headers});return {data:{value:envelope}};}};
 if(name.endsWith('/controller'))return {controllerHeaders:async()=>({'x-storage-controller-proof':'proof'})};
 if(name.endsWith('/frozen-model'))return {freezeModelSelection:()=>({id:'model',provider:'openai',model:'m',connection_hash:'c'.repeat(64)})};
 if(name.endsWith('/server-config'))return {getActiveConfig:async()=>({id:'model'})};
 if(name.endsWith('/prisma'))return {prismaRaw:{skill:{findMany:async()=>[]},parsedFlow:{findMany:async()=>[]}}};
 if(name.endsWith('/contracts'))return {DiagnosisError:class extends Error{},optimizationEligibility:()=>null};
 if(name.endsWith('/subagent-inference'))return {inferSubagentNamesFromInteractions:(rows:any[])=>rows.map(row=>({...row,subagent:true}))};
 if(name.endsWith('/interaction-content'))return {normalizeClaudeCodeInteractionsForStorage:(rows:any[])=>rows.map(row=>({...row,normalized:true}))};
 if(name.endsWith('version-snapshot'))return {loadSkillVersionSnapshot:()=>({'SKILL.md':'frozen'})};
 throw Error(name);
 }});return {api:module.exports as Record<string,Function>,calls,snapshot,envelope};}
test('core diagnosis read and source validation retain immutable source IDs without username authorization',async()=>{const f=load();assert.equal(typeof f.api.readCoreDiagnosis,'function');assert.equal((await f.api.readCoreDiagnosis('run')).id,'run');await f.api.verifyCoreDiagnosisSource('run');assert.equal(f.calls[0].body.diagnosis_id,'run');assert.equal(f.calls[1].body.action,'verify_source');assert.ok(!('user' in f.calls[0].body));});
test('current frozen assets omit the retired generator and carry the selected model', async () => {
 const f=load();const assets=await f.api.freezeCoreDiagnosisAssets();
 assert.equal(assets.generator,undefined);assert.equal(assets.model_selection.id,'model');assert.deepEqual(Array.from(assets.frozen_skills),[]);
});
test('worker mutations carry controller proof without invoking the retired worker', async () => {
 const f=load();await f.api.diagnosisCoreRequest('claim',{diagnosis_id:'run'},undefined,true);
 assert.equal(f.calls[0].body.action,'claim');assert.equal(f.calls[0].headers['x-storage-controller-proof'],'proof');
 assert.equal(f.api.submitCoreDiagnosis,undefined);assert.equal(f.api.freezeCoreTraceReport,undefined);
});

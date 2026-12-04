import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import * as contracts from '../src/lib/diagnosis/contracts';
import * as fingerprints from '../src/lib/engine/experiment/dataset-case-snapshot';
function fixture(changed=false,historical=false,agentDebug=true,workbenchTimeout?:number){let sourceReads=0;let candidate:any;let recordState:any={id:'record',user:'trusted',status:'pending_retest',skillName:'skill',baseVersion:2,candidateContentHash:'candidate',sourceRefsJson:'[{"type":"diagnosis","id":"diagnosis"}]'};const config:any={datasetId:'dataset',caseIds:['input'],executionTarget:{workerId:'worker',platform:'p',agent:'a',model:'model',timeoutSeconds:60},coreAssets:{releases:{dataset:'release'}}};if(workbenchTimeout!==undefined){delete config.executionTarget.timeoutSeconds;config.runtime={timeoutMs:workbenchTimeout};}const source:any={...(workbenchTimeout!==undefined?{scope:'skill-workbench',preset:'use-case'}:{}),id:'source',name:'source',type:'single',status:'done',deletedAt:null,configSnapshotJson:JSON.stringify(config),evaluatorIdsJson:'["judge"]',evaluatorConfigsJson:'{}',cases:[{id:'case',input:'query',datasetInput:'query',referenceOutput:'gold',actualOutput:'actual',executionId:'execution',caseValuesJson:'{"__agentInsightDatasetCase":{"caseId":"input"}}',results:[{id:'result',evaluatorId:'judge',status:'done',score:80,humanScore:null,updatedAt:'2026-11-14T00:00:00Z'}]}]};const frozen={experiment:{config,evaluatorConfigs:{},evaluatorIds:['judge']},case:{...source.cases[0]},execution:{id:'execution'},results:[{id:'result',updatedAt:source.cases[0].results[0].updatedAt}]};const calls:any[]=[];let verify=0;
 const context={actor:{username:'trusted'},operationKey:'request',request:new Request('http://localhost/retest'),options:{},rpc:async(action:string,payload:any)=>{calls.push([action,payload]);if(action==='read'&&payload.experiment_id==='source'){sourceReads++;const next=structuredClone(source);if(changed&&sourceReads>1)next.cases[0].results[0].updatedAt='changed';return {experiment:next};}if(action==='create'){candidate={...payload.experiment,id:'candidate-experiment'};return {experiment:candidate};}if(action==='read')return {experiment:{...candidate,cases:candidate.cases.map((row:any)=>({...row,taskId:'new-task',executionId:'new-execution',results:[{evaluatorId:'judge',score:90,status:'done',verdict:'pass'}]}))}};return {};}};
 let active=context;
 const module={exports:{}};let text='';try{text=readFileSync('src/lib/storage-core/diagnosis-retest.ts','utf8');}catch{return {api:{} as Record<string,Function>,calls,source,record:recordState};}
 vm.runInNewContext(ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,console,JSON,Date,Set,Map,AbortController,require:(name:string)=>{
 if(name.endsWith('/core-run'))return {AGENT_DEBUG_GENERATOR:'agent-debug-diagnosis:report'};
 if(name==='node:crypto')return {createHash,randomUUID:()=> 'candidate-case'};
 if(name.endsWith('/experiments'))return {requireCoreExperimentContext:()=>active,runWithCoreExperimentContext:async(next:any,fn:Function)=>{const previous=active;active=next;try{return await fn();}finally{active=previous;}}};
 if(name.endsWith('/server-config'))return {getActiveConfig:async()=>({id:'current-model',apiKey:'private-current-key'})};
 if(name.endsWith('/frozen-model'))return {freezeModelSelection:(value:any)=>({id:value.id}),runWithFrozenModelConfiguration:async(_user:any,_model:any,fn:Function)=>fn()};
 if(name.endsWith('/experiment-assets'))return {freezeExperimentAssets:async(_context:any,data:any)=>{calls.push(['freeze-new-assets',data.id]);return {...data,configSnapshotJson:JSON.stringify({...JSON.parse(data.configSnapshotJson),coreAssets:{releases:{dataset:'current-release'}}})};}};
 if(name.endsWith('/diagnosis-consumer'))return {readCoreDiagnosis:async()=>({id:'diagnosis',status:'done',...(agentDebug?{generator:'agent-debug-diagnosis:report',report:{schema:'agent-debug',artifacts:{output:[]}}}:{}),source_model_selection_consistent:!historical,source_model_selection:historical?null:{id:'original-model'},snapshot:frozen,case_id:'case',experiment_id:'source',input_hash:'hash'}),verifyCoreDiagnosisSource:async()=>{verify++;return {valid:true,...(historical?{historical_origin:true}:{})};}};
 if(name.endsWith('/datasets'))return {withCoreDatasets:async(_r:any,fn:Function)=>fn(),coreDatasetRequest:async(_a:any,payload:any)=>{assert.equal(payload.version,historical?'current-release':'release');return {dataset:{cases:[{id:'input',input:'query',expectedOutput:'gold',values:{}}]}};}};
 if(name.endsWith('/prisma'))return {prismaRaw:{skillOptimizationRecord:{updateMany:async({where,data}:any)=>{if(where.status&&where.status!==recordState.status)return {count:0};recordState={...recordState,...data};return {count:1};},update:async({data}:any)=>{recordState={...recordState,...data};}}}};
 if(name.endsWith('/trace-generation'))return {generateExperimentTraces:async(args:any)=>{calls.push(['native',args]);return {readyCaseIds:args.cases.map((row:any)=>row.caseId),failedCaseIds:[]};}};
 if(name.endsWith('/run-experiment'))return {evaluateEvalExperimentCase:async()=>[{evaluatorId:'judge',status:'done',score:90,verdict:'pass'}]};
 if(name.endsWith('/contracts'))return contracts;if(name.endsWith('/dataset-case-snapshot'))return fingerprints;
 throw Error(name);
 }});return {api:module.exports as Record<string,Function>,calls,source,record:recordState,get state(){return recordState;},get verify(){return verify;}};}
test('core diagnosis candidate retest uses sealed Dataset release and original native target without old Experiment access',async()=>{const f=fixture();assert.equal(typeof f.api.retestCoreDiagnosisCase,'function');const result=await f.api.retestCoreDiagnosisCase(f.record,f.source,{'SKILL.md':'candidate'});assert.equal(result.passed,true);assert.equal(result.sourceScore,80);assert.equal(result.candidateScore,90);assert.equal(f.state.status,'retest_passed');const create=f.calls.find(row=>row[0]==='create')[1];assert.equal(create.operation_request.candidate_content_hash,'candidate');assert.equal(create.operation_request.diagnosis_input_hash,'hash');assert.equal(create.operation_request.diagnosis_id,'diagnosis');const native=f.calls.find(row=>row[0]==='native')[1];assert.equal(native.workerId,'worker');assert.equal(native.model,'model');assert.equal(native.skillExecution.skill.files['SKILL.md'],'candidate');assert.ok((f.verify||0)>=2);});
test('changed source evidence rejects passing candidate scores',async()=>{const f=fixture(true);assert.equal(typeof f.api.retestCoreDiagnosisCase,'function');await assert.rejects(f.api.retestCoreDiagnosisCase(f.record,f.source,{'SKILL.md':'candidate'}),/来源证据/);assert.equal(f.state.status,'retest_failed');});

test('verified historical diagnosis starts a fresh retest with current model/assets and explicit origin',async()=>{const f=fixture(false,true);const result=await f.api.retestCoreDiagnosisCase(f.record,f.source,{'SKILL.md':'candidate'});assert.equal(result.passed,true);const created=f.calls.find(row=>row[0]==='create')[1];const config=JSON.parse(created.experiment.configSnapshotJson);assert.equal(config.coreAssets.releases.dataset,'current-release');assert.equal(config.coreDiagnosisSource.id,'diagnosis');assert.equal(config.coreDiagnosisSource.inputHash,'hash');assert.equal(config.coreDiagnosisSource.historicalOrigin,true);assert.equal(config.coreDiagnosisSource.newModelSelection.id,'current-model');assert.equal(f.calls.filter(row=>row[0]==='freeze-new-assets').length,1);assert.ok(!JSON.stringify(created).includes('private-current-key'));assert.ok(!f.calls.some(row=>['claim','renew','complete'].includes(row[0])&&row[1]?.diagnosis_id==='diagnosis'));});

test('retired reports cannot start a new optimization retest', async () => {
 const f=fixture(false,false,false);
 await assert.rejects(f.api.retestCoreDiagnosisCase(f.record,f.source,{'SKILL.md':'candidate'}),/来源已失效/);
 assert.equal(f.calls.length,0);
});


test('workbench diagnosis retest preserves the frozen runtime timeout used by its native baseline',async()=>{
 const f=fixture(false,false,true,120000);
 await f.api.retestCoreDiagnosisCase(f.record,f.source,{'SKILL.md':'candidate'});
 assert.equal(f.calls.find(row=>row[0]==='native')[1].timeoutSeconds,120);
});
for(const timeout of [0,120001,3601000])test(`workbench diagnosis retest rejects invalid frozen timeout ${timeout}`,async()=>{
 const f=fixture(false,false,true,timeout);
 await assert.rejects(f.api.retestCoreDiagnosisCase(f.record,f.source,{'SKILL.md':'candidate'}),/缺少可复测配置/);
 assert.ok(!f.calls.some(row=>row[0]==='native'||row[0]==='create'));
});

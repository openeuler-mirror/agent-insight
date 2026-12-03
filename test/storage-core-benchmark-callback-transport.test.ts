import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const capability='bcap_'+Buffer.from('scoped fixture').toString('base64url')+'.'+'a'.repeat(64);
const request={runId:'job',platformBaseUrl:'https://platform.test',callbackBaseUrl:'https://platform.test/api/benchmark/v1/runs/job',callbackHeaders:{'x-agent-insight-callback-token':capability}};

test('the actual executor forwards both the authenticated device and narrowly scoped capability',async()=>{
 const {AgentInsightCallbackClient,dispatchDigest}=require('../services/executor/src/index.cjs') as {AgentInsightCallbackClient:new(options:Record<string,unknown>)=>{progress(request:unknown,stage:string):Promise<unknown>;uploadArtifact(request:unknown,artifact:unknown):Promise<unknown>;complete(request:unknown,completion:unknown):Promise<unknown>};dispatchDigest:(request:unknown)=>string};
 const headers:Headers[]=[];const client=new AgentInsightCallbackClient({clientId:'actual-device',deviceCredential:'device-secret',insightBaseUrl:'https://platform.test',fetchImpl:async(_url:unknown,options:RequestInit)=>{headers.push(new Headers(options.headers));return Response.json({accepted:true});}});
 const value={...request,task:{task:'fixture'},timeoutSeconds:30};const legacy={...value};delete legacy.callbackHeaders;assert.equal(dispatchDigest(value),dispatchDigest(legacy));
 await client.progress(value,'agent_running');await client.uploadArtifact(value,{name:'answer.txt',mediaType:'text/plain',sha256:'sha256:'+'a'.repeat(64),bytes:Buffer.from('answer')});await client.complete(value,{kind:'execution',status:'succeeded'});
 assert.deepEqual(headers.map(value=>[value.get('authorization'),value.get('x-agent-insight-client-id'),value.get('x-agent-insight-callback-token')]),Array(3).fill(['Bearer device-secret','actual-device',capability]));
});

test('callback bridge signs the actual device into the exact body without forwarding an API credential',async()=>{
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');const os=await import('node:os');const path=await import('node:path');const {benchmarkCallbackRpc}=await import('@/lib/benchmark/core-store');const {signControllerPayload}=await import('@/lib/storage-core/controller');
 const directory=await mkdtemp(path.join(os.tmpdir(),'benchmark-device-proof-'));const key=path.join(directory,'controller');await writeFile(key,'a'.repeat(64),{mode:0o600});const previous={key:process.env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE,url:process.env.AGENT_INSIGHT_STORAGE_CORE_URL};process.env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE=key;process.env.AGENT_INSIGHT_STORAGE_CORE_URL='http://127.0.0.1:19000';
 const value='bcap_'+Buffer.from(JSON.stringify({principal_id:'principal',workspace_id:'workspace'})).toString('base64url')+'.'+'a'.repeat(64);
 try{await benchmarkCallbackRpc({capability:value,verifiedDeviceClientId:'actual-device',fetcher:async(_url,options)=>{const body=String(options?.body);const headers=new Headers(options?.headers);assert.equal(JSON.parse(body).verified_device_client_id,'actual-device');assert.equal(headers.get('x-benchmark-device-client'),'actual-device');assert.equal(headers.get('x-storage-benchmark-device-proof'),signControllerPayload('a'.repeat(64),'benchmark-device/v1','principal','workspace',body));assert.equal(headers.get('authorization'),null);assert.equal(body.includes(value),false);return Response.json({value:{accepted:true}});}},'progress',{job_id:'job',verified_device_client_id:'forged-device'});}finally{if(previous.key===undefined)delete process.env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE;else process.env.AGENT_INSIGHT_STORAGE_CORE_CONTROLLER_FILE=previous.key;if(previous.url===undefined)delete process.env.AGENT_INSIGHT_STORAGE_CORE_URL;else process.env.AGENT_INSIGHT_STORAGE_CORE_URL=previous.url;await rm(directory,{recursive:true,force:true});}
});

test('TypeScript and the executor use the same business fields for the dispatch digest',async()=>{
 const {benchmarkDispatchDigest}=await import('../packages/benchmark-protocol/src/contracts');
 const {dispatchDigest}=require('../services/executor/src/index.cjs');
 const execution={runId:'fixed',task:{input:'public'},callbackBaseUrl:'https://platform.test/callback',timeoutSeconds:30,callbackHeaders:{'x-agent-insight-callback-token':capability},clientId:'private-target',requestDigest:'sha256:'+'c'.repeat(64)};
 assert.equal(benchmarkDispatchDigest(execution as never),dispatchDigest(execution));
});

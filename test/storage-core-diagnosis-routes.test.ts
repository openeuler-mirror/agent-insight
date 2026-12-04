import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

test('original API transport supplies the existing Key to diagnosis without a new login state',async()=>{
 const exports:Record<string,unknown>={};const calls:RequestInit[]=[];let key:string|null='existing-key';
 const apiFile=resolve('src/lib/client/api.ts');
 const source=ts.transpileModule(fs.readFileSync(apiFile,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(source,{exports,require:createRequire(apiFile),Headers,process:{env:{}},window:{},localStorage:{getItem:(name:string)=>name==='api_key'?key:null},fetch:async(_url:string,options:RequestInit)=>{calls.push(options);return new Response();}});
 const send=exports.apiFetch as (url:string,options?:RequestInit)=>Promise<Response>;
 await send('/api/agent-debug/runs?executionId=task');assert.equal(new Headers(calls.at(-1)?.headers).get('x-witty-api-key'),'existing-key');
 await send('/api/agent-debug/runs?modeNames=1');assert.equal(new Headers(calls.at(-1)?.headers).get('x-witty-api-key'),'existing-key');
 await send('/api/agent-debug/runs',{method:'POST',body:'{}'});assert.equal(new Headers(calls.at(-1)?.headers).get('x-witty-api-key'),'existing-key');
 await send('/api/agent-debug/runs?runId=report',{headers:{authorization:'Bearer explicit'}});assert.equal(new Headers(calls.at(-1)?.headers).has('x-witty-api-key'),false);
 key='switched-key';await send('/api/agent-debug/runs',{method:'POST',body:'{}'});assert.equal(new Headers(calls.at(-1)?.headers).get('x-witty-api-key'),'switched-key');
 key=null;await send('/api/agent-debug/runs');assert.equal(new Headers(calls.at(-1)?.headers).has('x-witty-api-key'),false);
 for(const path of ['/api/user-evaluators','/api/eval/settings','/api/evaluation/result']){key='existing-key';await send(path);assert.equal(new Headers(calls.at(-1)?.headers).get('x-witty-api-key'),'existing-key');}
 key=null;await send('/api/auth/apikey');assert.equal(new Headers(calls.at(-1)?.headers).has('x-witty-api-key'),false);
 key='current';await send('/api/agent-debug/runs',{headers:{'x-witty-api-key':'explicit'}});assert.equal(new Headers(calls.at(-1)?.headers).get('x-witty-api-key'),'explicit');
});

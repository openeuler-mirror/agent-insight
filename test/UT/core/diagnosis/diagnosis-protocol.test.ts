import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiagnosisPluginRegistry } from '../../../../extensions/diagnosis/analyzers/registry';
import { pluginSubmission, validateOptions, validateOptionsSchema, validatePluginResult } from '../../../../packages/core/diagnosis/validation/diagnosis-plugin-input';
import type { DiagnosisPlugin } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
const plugin = (version: string, key = 'example'): DiagnosisPlugin => ({descriptor:{protocolVersion:1,ref:{key,version},digest:'a'.repeat(64),title:{zh:'样例',en:'Example'},requiredEvidence:['trace'],optionsSchema:{type:'object',properties:{},additionalProperties:false},requiresModel:false,report:{type:'example-report',version:'1',renderer:'generic'}},async analyze(){return {summary:'Example',findings:[],report:{type:'example-report',version:'1',renderer:'generic',sections:[]}};}});
test('registry distinguishes schemes by name, validates pinned revisions and protects descriptor snapshots',()=>{
 const first=plugin('1'),second=plugin('1','alternative');const r=createDiagnosisPluginRegistry([first,second]);
 assert.equal(r.list().length,2);assert.equal(r.get({key:'example',version:'1'})?.descriptor.ref.version,'1');
 assert.equal(r.get({key:'example',version:'3'}),undefined);assert.throws(()=>createDiagnosisPluginRegistry([first,first]));
 assert.throws(()=>createDiagnosisPluginRegistry([first,plugin('2')]));
 r.list()[0].title.en='changed';assert.equal(r.get(first.descriptor.ref)?.descriptor.title.en,'Example');
});
test('protocol validates declared analyzer options instead of requiring one algorithm parameter shape',()=>{
 const schema={type:'object' as const,properties:{depth:{type:'integer' as const,minimum:1,maximum:5}},required:['depth'],additionalProperties:false};
 validateOptionsSchema(schema);validateOptions({depth:3},schema);
 for(const value of [{},{depth:0},{depth:2,anchors:[]},{depth:'2'}])assert.throws(()=>validateOptions(value,schema));
 assert.throws(()=>validateOptionsSchema({type:'object',oneOf:[]} as never));
 assert.throws(()=>pluginSubmission({protocolVersion:2,executionId:'trace'}));
 assert.throws(()=>pluginSubmission({executionId:'trace',options:JSON.parse('{"__proto__":{}}')}));
 assert.equal(pluginSubmission({executionId:'trace',options:{depth:3}}).options?.depth,3);
});
test('reports share an envelope while custom payloads and standard sections can differ',async()=>{
 const p=plugin('1');const result=await p.analyze({projectId:'p',workspaceId:'w',principalId:'u',requestId:'r'},{protocolVersion:1,evidence:[],options:{}},{async readEvidence(){},async publish(){}});
 validatePluginResult({...result,report:{...result.report,sections:[{type:'table',title:'Details',columns:['A'],rows:[[1]]}],payload:{ownShape:{items:[1,2]}}}},p.descriptor);
 assert.throws(()=>validatePluginResult({...result,report:{...result.report,type:'foreign'}},p.descriptor));
 assert.throws(()=>validatePluginResult({...result,report:{...result.report,sections:[{type:'table',title:'Bad',columns:['A'],rows:[[1,2]]}]}},p.descriptor));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createToolAgentRuntime } from '../../../../../packages/core/foundation/agent-runtime/adapters/tool-agent';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
const context = { projectId:'p',principalId:'owner',requestId:'r' };
const logger = {log() {}};
const code = (expected: string) => (error: unknown) => error instanceof ApplicationError && error.definition.code===expected;
test('parallel independent searches receive separate read-only histories', async()=>{
  let searches=0;
  const runtime=createToolAgentRuntime({logger,instanceId:'test',async complete(_context,prompt){
    if(prompt.includes('\nIndependent read-only context;')) {
      if(!prompt.split('\nTool history:\n').at(-1)) return {text:JSON.stringify({tool:'inspect'})};
      searches++;return {text:JSON.stringify({tool:'done',answer:'Evidence found'})};
    }
    return {text:prompt.includes('"action"')?JSON.stringify({tool:'verify'}):JSON.stringify({tool:'delegate',tasks:['linear search','bisection search']})};
  }});
  const seen:boolean[]=[];
  await runtime.run(context,{agentKey:runtime.key,prompt:'Inspect evidence.',tools:[
    {name:'inspect',description:'read evidence',async invoke(_c,_a,scope){seen.push(scope.readOnly);return {output:'saved evidence'};}},
    {name:'verify',description:'verify final output',async invoke(_c,_a,scope){assert.equal(scope.readOnly,false);return {output:'verified',completed:true};}},
  ]});
  assert.equal(searches,2);assert.deepEqual(seen,[true,true]);
});
test('an uncooperative model is bounded by cancellation and by the runtime deadline', async t => {
  // Simulate a live request so Node 22 can deliver the runtime's unref'ed deadline.
  const stalled = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('Model request outlived the runtime deadline')), 5000);
    t.after(() => clearTimeout(timer));
  });
  const runtime = createToolAgentRuntime({ logger, instanceId: 'test', complete: () => stalled });
  const input={agentKey:runtime.key,prompt:'Wait.',tools:[{name:'verify',description:'verify',async invoke(){return {output:'done',completed:true};}}]};
  await assert.rejects(runtime.run(context,{...input,timeoutMs:30}),code('AGENT_RUNTIME_TIMEOUT'));
  const controller=new AbortController();const waiting=runtime.run({...context,signal:controller.signal},input);controller.abort();
  await assert.rejects(waiting,code('AGENT_RUNTIME_CANCELLED'));
});

test('tool progress is awaited before the next model decision and receives the control scope', async () => {
  let published = false;
  let calls = 0;
  const runtime = createToolAgentRuntime({logger,instanceId:'test',async complete(_context,prompt,_model,generation){
    assert.equal(generation?.readOnly,false);
    assert.equal(prompt.split('Inspect evidence once.').length,2);
    if(calls++===0)return {text:'{"tool":"inspect"}'};
    assert.equal(published,true);
    return {text:'{"tool":"verify"}'};
  }});
  await runtime.run(context,{agentKey:runtime.key,prompt:'Inspect evidence once.',tools:[
    {name:'inspect',description:'read evidence',async invoke(){return {output:'observed'};}},
    {name:'verify',description:'verify output',async invoke(){return {output:'verified',completed:true};}},
  ],async onEvent(event){assert.equal(event.name,'inspect');await new Promise(resolve=>setTimeout(resolve,5));published=true;}});
  assert.equal(calls,2);
});


test('invalid model envelopes receive bounded protocol feedback before any tool executes', async () => {
  let calls = 0, executions = 0;
  const events: string[] = [];
  const runtime = createToolAgentRuntime({logger, instanceId:'test', async complete(_context,prompt) {
    calls++;
    if(calls === 1) return {text:'{"candidates":[]}'};
    assert.match(prompt,/No tool from your rejected response was executed/);
    if(calls === 2) return {text:'not JSON'};
    return {text:'{"tool":"verify"}'};
  }});
  await runtime.run(context,{agentKey:runtime.key,prompt:'Inspect evidence.',tools:[
    {name:'verify',description:'verify',async invoke(){executions++;return {output:'verified',completed:true};}},
  ],onEvent(event){events.push(event.code ?? event.status);}});
  assert.equal(calls,3);assert.equal(executions,1);
  assert.deepEqual(events,['AGENT_RUNTIME_MODEL_OUTPUT_INVALID','AGENT_RUNTIME_MODEL_OUTPUT_INVALID']);
  calls=0;
  const invalid=createToolAgentRuntime({logger,instanceId:'test',async complete(){calls++;return {text:'[]'};}});
  await assert.rejects(invalid.run(context,{agentKey:invalid.key,prompt:'Inspect evidence.',tools:[
    {name:'verify',description:'verify',async invoke(){assert.fail('invalid envelopes must not execute tools');}},
  ]}),code('AGENT_RUNTIME_MODEL_OUTPUT_INVALID'));
  assert.equal(calls,3);
});


test('model protocol recovery has its own budget after recoverable tool failures', async () => {
  let calls=0;
  const runtime=createToolAgentRuntime({logger,instanceId:'test',async complete(){
    calls++;
    if(calls<=2)return {text:'{"tool":"reject"}'};
    if(calls<=4)return {text:'{"report":[]}'};
    return {text:'{"tool":"verify"}'};
  }});
  await runtime.run(context,{agentKey:runtime.key,prompt:'Inspect.',tools:[
    {name:'reject',description:'reject',async invoke(){throw new Error('recoverable');}},
    {name:'verify',description:'verify',async invoke(){return {output:'verified',completed:true};}},
  ]});
  assert.equal(calls,5);
});


test('truncated completions retry once with concise generation and never execute partial output',async()=>{
 let calls=0,executions=0;const events:string[]=[];
 const truncated=()=>new ApplicationError({code:'MODEL_COMPLETION_TRUNCATED',category:'upstream-failure',safeMessage:'Output limit',retryable:false});
 const runtime=createToolAgentRuntime({logger,instanceId:'test',async complete(_c,prompt,_m,generation){
  if(calls++===0){assert.equal(generation?.concise,undefined);throw truncated();}
  assert.equal(generation?.concise,true);assert.match(prompt,/no tool was executed/);return {text:'{"tool":"verify"}'};
 }});
 const input={agentKey:runtime.key,prompt:'Inspect.',tools:[{name:'verify',description:'verify',async invoke(){executions++;return {output:'verified',completed:true};}}]};
 await runtime.run(context,{...input,onEvent(event){events.push(event.code??event.status);}});
 assert.equal(calls,2);assert.equal(executions,1);assert.deepEqual(events,['MODEL_COMPLETION_TRUNCATED']);
 calls=0;
 const failing=createToolAgentRuntime({logger,instanceId:'test',async complete(){calls++;throw truncated();}});
 await assert.rejects(failing.run(context,input),code('MODEL_COMPLETION_TRUNCATED'));assert.equal(calls,2);
});

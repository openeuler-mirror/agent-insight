import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiagnosisClient } from '../../../../../apps/web/src/lib/api/diagnosis';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

test('pins the selected Trace revision and submits only the approved evidence fields', async () => {
  const calls: { path: string; init?: RequestInit }[] = [];
  const signal = new AbortController().signal;
  const artifact = { id: 'artifact', revision: '1', digest: 'sha256:digest' };
  const client = createDiagnosisClient(async (path, init) => {
    calls.push({ path: String(path), init });
    return calls.length === 1
      ? Response.json({ traceId: 'trace/a', revision: 'selected', artifact: { ...artifact, projectId: 'project/b', sizeBytes: 12 } })
      : Response.json({ id: 'diagnosis/1' }, { status: 202 });
  });
  assert.deepEqual(await client.startForTrace('project/b', 'trace/a', 'selected', 'operation', signal), { id: 'diagnosis/1' });
  assert.deepEqual(calls.map(({ path }) => path), [
    '/v1/projects/project%2Fb/observation/traces/trace%2Fa/snapshots',
    '/v1/projects/project%2Fb/diagnosis/runs',
  ]);
  assert.deepEqual(calls.map(({ init }) => JSON.parse(String(init?.body))), [
    { revision: 'selected' }, { protocolVersion: 1, executionId: 'trace/a', evidence: [{ artifact, traceId: 'trace/a' }] },
  ]);
  for (const { init } of calls) {
    assert.equal(init?.credentials, 'same-origin');
    assert.equal(init?.signal, signal);
    assert.equal(new Headers(init?.headers).get('idempotency-key'), 'operation');
  }
});

test('keeps platform diagnostics and identifies unavailable migration routes', async () => {
  const envelope = { code: 'DIAGNOSIS_FORBIDDEN', error_id: 'error', request_id: 'request', message: '没有诊断权限', retryable: false };
  const forbidden = createDiagnosisClient(async path => {
    assert.equal(path, '/v1/projects/project/diagnosis/runs/diagnosis%2F1');
    return Response.json(envelope, { status: 403 });
  });
  await assert.rejects(forbidden.getRun('project', 'diagnosis/1'), (error: unknown) =>
    error instanceof ApiRequestError && error.status === 403 && error.details.error_id === 'error');
  const unavailable = createDiagnosisClient(async () => Response.json({ code: 'NOT_FOUND' }, { status: 404 }));
  await assert.rejects(unavailable.getRun('project', 'diagnosis'), { status: 404, message: /WEB_API_RESPONSE_ERROR/ });
  const wrongRun = createDiagnosisClient(async () => Response.json({ id: 'another-run', state: 'running' }));
  await assert.rejects(wrongRun.getRun('project', 'diagnosis'), /WEB_API_RESPONSE_ERROR/);
});

const reply=(value:unknown)=>new Response(JSON.stringify(value),{status:200,headers:{'Content-Type':'application/json'}});
test('task client consumes all cursor pages and routes historical stop/delete through diagnosis resources',async()=>{
 const calls:{path:string;init?:RequestInit}[]=[];
 const client=createDiagnosisClient((async(input:RequestInfo|URL,init?:RequestInit)=>{
  const path=String(input);calls.push({path,init});
  if(path.includes('?'))return reply(path.includes('cursor=next')?{items:[{id:'legacy',state:'completed'}]}:{items:[{id:'modern',state:'queued'}],nextCursor:'next'});
  if(path.endsWith('/stop'))return reply({id:'trace-diagnosis-run-old',state:'cancelled'});
  if(path.includes('/artifacts/'))return reply(null);
  if(init?.method==='DELETE')return reply({deletedIds:['legacy']});
  return reply({id:'diagnosis-run-new'});
 })as typeof fetch);
 assert.deepEqual((await client.list('default','execution')).map(run=>run.id),['modern','legacy']);
 await client.start('default','execution',[3],'request-key');
 assert.deepEqual(JSON.parse(String(calls.at(-1)!.init!.body)),{executionId:'execution',options:{anchors:[3]}});
 assert.equal((calls.at(-1)!.init!.headers as Record<string,string>)['Idempotency-Key'],'request-key');
 await client.stop('default','trace-diagnosis-run-old');assert.equal(calls.at(-1)!.path,'/v1/projects/default/diagnosis/runs/trace-diagnosis-run-old/stop');
 assert.equal(await client.artifact('default','modern','custom.json'),null);
 await client.remove('default',['legacy']);assert.equal(calls.at(-1)!.path,'/v1/projects/default/diagnosis/runs');
 assert.ok(calls.every(call=>call.path.startsWith('/v1/projects/default/diagnosis/runs')));
});
test('task client rejects a repeated cursor instead of silently truncating or looping',async()=>{
 const client=createDiagnosisClient((async()=>reply({items:[],nextCursor:'same'}))as typeof fetch);
 await assert.rejects(client.list('default'));
});

test('the unified diagnosis client rejects bad snapshots and artifacts without issuing an unpinned run', async () => {
  let calls = 0;
  const api = createDiagnosisClient(async () => { calls++; return Response.json({ traceId: 'other', revision: 'r', artifact: { id: 'a', revision: '1', digest: 'd' } }); });
  await assert.rejects(api.startForTrace('p', 'trace', 'r', 'key'), /WEB_DIAGNOSIS_EVIDENCE_MISMATCH/);
  assert.equal(calls, 1);
  const malformed = createDiagnosisClient(async () => new Response('<html>not JSON</html>'));
  await assert.rejects(malformed.artifact('p', 'run', 'custom.json'), /WEB_API_RESPONSE_ERROR/);
  assert.equal(await createDiagnosisClient(async () => Response.json(null)).artifact('p', 'run', 'custom.json'), null);
});

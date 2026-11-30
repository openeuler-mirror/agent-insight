import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { createTaskModelController } from '../../../../../apps/server/src/controllers/task-model';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/project-request';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createDocumentParserMock, createTaskModelProxyMock } from '../../../../../packages/core/foundation/task-model/adapters/task-model-mock';

async function setup(t: TestContext) {
  const authorize: ProjectRequest = async (req, projectId, requestId) => {
    const cookie = req.headers.cookie === 'obs_session=mock';
    const principalId = cookie ? 'owner' : /^Bearer fixture-(owner|other)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!principalId) throw new ApplicationError({
      code: 'AUTH_REQUIRED', category: 'unauthenticated', safeMessage: 'Login required.', retryable: false,
    });
    return { projectId, principalId, workspaceId: projectId, requestId };
  };
  let now = Date.UTC(2026, 10, 28);
  const controller = createTaskModelController({
    authorize, documents: createDocumentParserMock(), taskProxy: createTaskModelProxyMock({ now: () => now }), maxBodyBytes: 4096,
  });
  const server = createServer((req, res) => {
    void controller(req, res, new URL(req.url!, 'http://localhost'), 'test').then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      if (error instanceof ApplicationError) json(res, httpStatusForError(error.definition.category), { code: error.definition.code });
      else json(res, 500, { code: 'TEST_ERROR', message: error.message });
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  function request(path: string, options: {
    projectId?: string; principal?: 'owner' | 'other' | 'cookie' | 'anonymous'; data?: unknown; form?: FormData; body?: string; mediaType?: string;
  } = {}) {
    const { projectId = 'team', principal = 'owner', data, form, body, mediaType } = options;
    return fetch('http://127.0.0.1:' + address.port + '/v1/projects/' + projectId + '/platform/' + path, {
      method: 'POST',
      headers: {
        ...(principal === 'cookie' ? { cookie: 'obs_session=mock' } :
          principal === 'anonymous' ? {} : { authorization: 'Bearer fixture-' + principal }),
        ...(data !== undefined ? { 'content-type': 'application/json' } : mediaType ? { 'content-type': mediaType } : {}),
      },
      body: data === undefined ? form ?? body : JSON.stringify(data),
    });
  }
  return { request, advance: (delta: number) => { now += delta; } };
}

test('task proxy enforces scope and produces replay-stable lifecycle summaries', async t => {
  const { request, advance } = await setup(t);
  const path = 'task-proxy/task-1';
  const start = { query: 'A demo query', label: 'fixture', model: 'mock-model' };
  assert.equal((await request(path + '/start', { principal: 'cookie', data: start })).status, 401);
  const started = await request(path + '/start', { data: start });
  assert.equal(started.status, 200);
  const initial = await started.json();
  assert.deepEqual(await (await request(path + '/start', { data: start })).json(), initial);
  assert.equal((await request(path + '/start', { data: { model: 'new' } })).status, 409);
  assert.equal((await request(path + '/start', { principal: 'other', data: start })).status, 404);
  const prompt = { messages: [{ role: 'user', content: 'Value retained only by the caller' }] };
  assert.equal((await request(path + '/v1/messages', { principal: 'other', data: prompt })).status, 404);
  assert.equal((await request(path + '/v1/messages', { projectId: 'other', data: prompt })).status, 404);
  assert.equal((await request(path + '/v1/embeddings', { data: prompt })).status, 404);
  const completion = await request(path + '/v1/chat/completions', { data: prompt });
  assert.equal(completion.status, 200);
  const result = await completion.json();
  assert.equal(result.model, 'mock-model');
  assert.equal(result.choices[0].message.role, 'assistant');
  assert.match(result.choices[0].message.content, /offline/i);
  assert.doesNotMatch(JSON.stringify(result), /Value retained/);
  advance(2500);
  const closed = await request(path + '/end');
  assert.equal(closed.status, 200);
  const end = await closed.json();
  assert.equal(end.summary.duration, 2.5);
  assert.equal(end.summary.tokens, result.usage.total_tokens);
  assert.equal(end.upload_result.mode, 'mock');
  advance(2000);
  assert.deepEqual(await (await request(path + '/end')).json(), end);
  assert.equal((await request(path + '/v1/chat/completions', { data: prompt })).status, 409);
});

test('both model protocols produce their own JSON and SSE response shape', async t => {
  const { request } = await setup(t);
  const base = 'task-proxy/task-stream';
  assert.equal((await request(base + '/start')).status, 200);
  const message = { model: 'chosen-model', messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }] };
  const invalid = await request(base + '/v1/messages', { data: { messages: ['no role'] } });
  assert.equal(invalid.status, 400);
  const messageResult = await (await request(base + '/v1/messages', { data: message })).json();
  assert.equal(messageResult.model, 'chosen-model');
  assert.equal(messageResult.type, 'message');
  assert.equal(messageResult.content[0].type, 'text');
  const openAi = await request(base + '/v1/chat/completions', {
    data: { ...message, stream: true, stream_options: { include_usage: true } },
  });
  assert.equal(openAi.headers.get('content-type')?.split(';')[0], 'text/event-stream');
  const openAiData = await openAi.text();
  assert.match(openAiData, /chat\.completion\.chunk/);
  assert.match(openAiData, /"total_tokens":[0-9]+/);
  assert.match(openAiData, /data: \[DONE\]\n\n$/);
  const anthropic = await request(base + '/v1/messages', { data: { ...message, stream: true } });
  assert.equal(anthropic.headers.get('content-type')?.split(';')[0], 'text/event-stream');
  const anthropicData = await anthropic.text();
  assert.match(anthropicData, /^event: message_start\n/);
  assert.match(anthropicData, /event: content_block_delta\n/);
  assert.match(anthropicData, /event: message_stop\ndata: .*?\n\n$/);
});

function upload(name: string, mediaType: string, bytes: BlobPart) {
  const form = new FormData();
  form.append('document', new Blob([bytes], { type: mediaType }), name);
  return form;
}

test('document parser reads the single bounded UTF-8 upload and rejects unsupported input with safe errors', async t => {
  const { request } = await setup(t);
  const path = 'document-parsing';
  const form = upload('readme.md', 'text/markdown', '示例文档\n文本原样保留');
  assert.equal((await request(path, { principal: 'anonymous', form })).status, 401);
  assert.deepEqual(await (await request(path, { principal: 'cookie', form })).json(), { content: '示例文档\n文本原样保留' });
  assert.equal((await request(path, { data: { url: 'https://fixture.invalid/readme.md' } })).status, 415);
  const pdf = await request(path, { form: upload('readme.pdf', 'application/pdf', '%PDF-1.4') });
  assert.equal(pdf.status, 415);
  assert.deepEqual(await pdf.json(), { code: 'DOCUMENT_MOCK_PDF_UNSUPPORTED' });
  assert.equal((await request(path, { form: upload('broken.txt', 'text/plain', Uint8Array.from([0xff])) })).status, 422);
  assert.equal((await request(path, { form: upload('large.txt', 'text/plain', 'x'.repeat(5000)) })).status, 413);
  const duplicate = upload('first.txt', 'text/plain', 'first');
  duplicate.append('document', new Blob(['second']), 'second.txt');
  assert.equal((await request(path, { form: duplicate })).status, 400);
});

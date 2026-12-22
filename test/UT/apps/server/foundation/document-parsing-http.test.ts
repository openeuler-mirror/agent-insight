import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { createDocumentParsingController } from '../../../../../apps/server/src/controllers/foundation/common/document-parsing';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/shared/project-request';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createDocumentParser } from '../../../../../packages/core/foundation/common/document-parser';

async function setup(t: TestContext) {
  const authorize: ProjectRequest = async (req, projectId, requestId) => {
    const cookie = req.headers.cookie === 'obs_session=mock';
    if (!cookie && req.headers.authorization !== 'Bearer fixture-owner') throw new ApplicationError({
      code: 'AUTH_REQUIRED', category: 'unauthenticated', safeMessage: 'Login required.', retryable: false,
    });
    return { projectId, principalId: 'owner', workspaceId: projectId, requestId };
  };
  const controller = createDocumentParsingController({
    authorize, documents: createDocumentParser(), maxBodyBytes: 4096,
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
    principal?: 'owner' | 'cookie' | 'anonymous'; data?: unknown; form?: FormData;
  } = {}) {
    const { principal = 'owner', data, form } = options;
    return fetch('http://127.0.0.1:' + address.port + '/v1/projects/team/platform/' + path, {
      method: 'POST',
      headers: {
        ...(principal === 'cookie' ? { cookie: 'obs_session=mock' } :
          principal === 'anonymous' ? {} : { authorization: 'Bearer fixture-' + principal }),
        ...(data !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: data === undefined ? form : JSON.stringify(data),
    });
  }
  return { request };
}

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
  assert.equal(pdf.status, 503);
  assert.deepEqual(await pdf.json(), { code: 'DOCUMENT_PDF_PARSER_UNAVAILABLE' });
  assert.equal((await request(path, { form: upload('broken.txt', 'text/plain', Uint8Array.from([0xff])) })).status, 422);
  assert.equal((await request(path, { form: upload('large.txt', 'text/plain', 'x'.repeat(5000)) })).status, 413);
  const duplicate = upload('first.txt', 'text/plain', 'first');
  duplicate.append('document', new Blob(['second']), 'second.txt');
  assert.equal((await request(path, { form: duplicate })).status, 400);
});

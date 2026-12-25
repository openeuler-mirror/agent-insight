import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSkillWorkflowApi } from '../../../../../apps/web/src/lib/api/modules/optimization/skill-workflows';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/modules/observation/observation';

test('binds attachment upload and removal to the authenticated conversation', async () => {
  const auth = createSkillWorkflowApi(async (input, init) => {
    const url = new URL(String(input), 'https://example.invalid');
    assert.equal(url.pathname, '/v1/projects/team/optimization/skill-generator/attachments');
    assert.equal(init?.credentials, 'same-origin');
    if (init?.method === 'POST') {
      assert.ok(init.body instanceof FormData);
      assert.equal(init.body.get('threadId'), 'session-1');
      assert.equal(init.body.get('user'), null);
      assert.equal(init.body.getAll('files').length, 1);
      return Response.json({ items: [], accepted: [], errors: [] });
    }
    assert.equal(init?.method, 'DELETE');
    assert.equal(url.searchParams.get('name'), 'notes + specs.md');
    assert.equal(url.searchParams.get('threadId'), 'session-1');
    return Response.json({ ok: true, items: [] });
  });
  await auth.uploadAttachments('team', 'session-1', [new File(['notes'], 'notes.md')]);
  await auth.removeAttachment('team', 'session-1', 'notes + specs.md');
});

test('sends the last read modification time when editing and preserves the conflict error identifiers', async () => {
  const time = '2026-11-28T08:00:00.000Z';
  const failure = { message: '文件已更新', code: 'VERSION_CONFLICT', error_id: 'err-1', request_id: 'req-1', retryable: false };
  const api = createSkillWorkflowApi(async (input, init) => {
    assert.equal(input, '/v1/projects/team/optimization/skill-generator/files/content');
    assert.equal(init?.method, 'PUT');
    assert.deepEqual(JSON.parse(String(init.body)), {
      threadId: 'session-2', path: '/workspace/demo + docs/notes.md', content: '', previousModifiedAt: time,
    });
    return Response.json(failure, { status: 409 });
  });
  await assert.rejects(api.saveFile('team', 'session-2', '/workspace/demo + docs/notes.md', '', time), error => {
    assert.ok(error instanceof ApiRequestError);
    assert.deepEqual(error.details, failure);
    return true;
  });
});

test('stops the selected generation even while its stream uses a different abort signal', async () => {
  const signal = new AbortController().signal;
  const api = createSkillWorkflowApi(async (input, init) => {
    assert.equal(input, '/v1/projects/team/optimization/skill-generator/chat/stop');
    assert.equal(init?.signal, signal);
    assert.deepEqual(JSON.parse(String(init?.body)), { threadId: 'session-3' });
    return Response.json({ success: true, cancelled: true, runId: 'run-1' });
  });
  assert.equal((await api.stopChat('team', 'session-3', signal)).cancelled, true);
});

test('reads directories and the selected file for the same session and downloads binary contents', async () => {
  const path = '/workspace/demo /说明.md';
  const sizes = [3, 2];
  const calls: string[] = [];
  const api = createSkillWorkflowApi(async (input, init) => {
    assert.equal(init?.credentials, 'same-origin');
    const url = new URL(String(input), 'https://example.invalid');
    const suffix = url.pathname.split('/skill-generator/')[1];
    calls.push(suffix);
    if (suffix === 'download/session-4') {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'application/zip' } });
    }
    assert.equal(url.searchParams.get('threadId'), 'session-4');
    assert.equal(url.searchParams.get('path'), suffix === 'files/list' ? '/workspace' : path);
    if (suffix === 'files/download') return new Response(new Uint8Array([9, 5]));
    return Response.json(suffix === 'files/list' ? { path: '/workspace', items: [] } : { path });
  });
  await api.listFiles('team', 'session-4', '/workspace');
  await api.fileInfo('team', 'session-4', path);
  await api.fileContent('team', 'session-4', path);
  assert.equal((await api.downloadSession('team', 'session-4')).size, sizes[0]);
  assert.equal((await api.downloadFile('team', 'session-4', path)).size, sizes[1]);
  assert.deepEqual(calls, ['files/list', 'files/info', 'files/content', 'download/session-4', 'files/download']);
});

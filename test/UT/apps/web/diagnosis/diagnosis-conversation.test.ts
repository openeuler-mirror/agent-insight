import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiagnosisConversationApi } from '../../../../../apps/web/src/lib/api/diagnosis-conversation';
import { ApiRequestError } from '../../../../../apps/web/src/lib/api/observation';

function events(...chunks: string[]) {
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

test('reads fragmented diagnosis events, uses the platform session and sends explicit node IDs', async () => {
  const api = createDiagnosisConversationApi(async (path, init) => {
    assert.equal(path, '/v1/projects/team%20A/diagnosis/streams');
    assert.equal(init?.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(String(init?.body)), { executionId: 'exec', sessionId: 'saved', message: '为什么失败？', spanIds: ['node'] });
    return events('event: text\r\ndata: {"delta":"诊', '断"}\r\n\r\nevent: done\ndata: {"sessionId":"saved"}\n\n');
  });
  const chunks: string[] = [];
  assert.equal(await api.ask('team A', { executionId: 'exec', sessionId: 'saved', message: '为什么失败？', spanIds: ['node'] }, 'operation', s => chunks.push(s)), 'saved');
  assert.deepEqual(chunks, ['诊断']);
});

test('treats incomplete streams as interrupted and preserves coded SSE failures', async () => {
  const short = createDiagnosisConversationApi(async () => events('event: text\ndata: {"delta":"partial"}\n\n'));
  await assert.rejects(short.ask('p', { executionId: 'e', message: 'why' }, 'key', () => {}), /WEB_DIAGNOSIS_STREAM_INTERRUPTED/);
  const failure = createDiagnosisConversationApi(async () => events('event: error\ndata: {"message":"超时","code":"TIMEOUT","error_id":"err","request_id":"req","retryable":true}\n\n'));
  await assert.rejects(failure.ask('p', { executionId: 'e', message: 'why' }, 'key', () => {}),
    error => error instanceof ApiRequestError && error.details.error_id === 'err');
});

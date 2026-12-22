import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readServerEvents } from '../../../../../apps/web/src/lib/api/shared/event-stream';

function events(...chunks: (string | Uint8Array)[]) {
  return new Response(new ReadableStream<Uint8Array>({ start(controller) {
    for (const chunk of chunks) controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
    controller.close();
  } }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}
async function collect(response: Response, signal?: AbortSignal) {
  const frames = [];
  for await (const frame of readServerEvents(response, 'Stream interrupted', signal)) frames.push(frame);
  return frames;
}

test('the shared SSE decoder handles fragmented UTF-8, CRLF and multiline data', async () => {
  assert.deepEqual(await collect(events('event: text\r\ndata: {"delta":"诊', '断"}\r\n\r\nevent: done\ndata: {"sessionId":"saved"}\n\n')), [
    { event: 'text', data: '{"delta":"诊断"}' }, { event: 'done', data: '{"sessionId":"saved"}' },
  ]);
  assert.deepEqual(await collect(events('data: first\ndata: second\n\n')), [{ event: 'message', data: 'first\nsecond' }]);
  const bytes = new TextEncoder().encode('data: 诊断\n\n');
  assert.deepEqual(await collect(events(bytes.slice(0, 7), bytes.slice(7, 9), bytes.slice(9))), [{ event: 'message', data: '诊断' }]);
});

test('the shared SSE decoder rejects non-stream responses and bounds incomplete events', async () => {
  await assert.rejects(collect(Response.json({ text: 'not SSE' })), /WEB_API_RESPONSE_ERROR/);
  await assert.rejects(collect(events('data: ' + 'x'.repeat(2_000_001))), /WEB_API_RESPONSE_ERROR/);
});

test('the shared SSE decoder preserves cancellation while distinguishing a broken connection', async () => {
  const controller = new AbortController(), aborted = new DOMException('Cancelled', 'AbortError');
  controller.abort();
  const failed = (error: Error) => new Response(new ReadableStream({ pull(stream) { stream.error(error); } }), { headers: { 'content-type': 'text/event-stream' } });
  await assert.rejects(collect(failed(aborted), controller.signal), error => error === aborted);
  await assert.rejects(collect(failed(Error('socket closed'))), /Stream interrupted/);
});

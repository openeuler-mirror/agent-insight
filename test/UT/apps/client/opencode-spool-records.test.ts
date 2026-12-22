import assert from 'node:assert/strict';
import test from 'node:test';
import { createStateBuilder, mergeGraph } from '../../../../extensions/observation/agent-runtimes/opencode/spool-records.mjs';

const sessionID = 'ses_tool_only';
const callId = '11111111-1111-1111-1111-111111111111';

function event(type: string, properties: Record<string, unknown>) {
  return { kind: 'event', sessionID, payload: { type, event: { properties } } };
}

test('OpenCode keeps a tool-only assistant turn out of the error state when its single inference call failed', () => {
  const builder = createStateBuilder();
  builder.ingest(event('message.updated', {
    info: { id: 'msg_tool', sessionID, role: 'assistant', time: { created: 1_000 } },
  }));
  builder.ingest(event('message.part.updated', {
    part: {
      id: 'prt_tool', messageID: 'msg_tool', sessionID, type: 'tool', tool: 'read', callID: 'call_1',
      state: { status: 'completed', input: { path: 'a.ts' }, output: 'ok', time: { start: 1_000, end: 1_001 } },
    },
  }));
  builder.ingest({ kind: 'llm.request', sessionID, payload: { messageID: 'msg_tool', request_id: 'req_1' } });
  builder.ingest({ kind: 'llm.attempt', sessionID, payload: {
    messageID: 'msg_tool', request_id: 'req_1', attempt_id: 'att_1', call_id: callId, started_at: 1_000, state: 'failed',
  } });
  builder.ingest(event('session.error', {
    sessionID, error: { data: { message: 'rate limited', responseHeaders: { 'x-request-id': callId } } },
  }));

  const assistant = mergeGraph(builder.finish(), sessionID).find(message => message.messageID === 'msg_tool');
  assert.ok(assistant);
  assert.equal(assistant.tool_calls?.length, 1);
  assert.equal(assistant.status, undefined);
  assert.equal(assistant.error_summary, undefined);
});
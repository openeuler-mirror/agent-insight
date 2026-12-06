import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { decodeOtlpValue } from '../../../../../packages/core/observation/application/trace-input';
import { DurableCollaborationOutbox, relationKey } from '../../../../../extensions/observation/agent-runtimes/mcts-xgovernor/shared/collaboration-transport.cjs';

const endpoint = 'http://127.0.0.1:4100/v1/projects/default/observation/otlp/v1/logs';
const accepted = { 'X-Agent-Insight-Observation-Events-Accepted': '1' };
const binding = { collaborationId: 'mcts.example', sessionId: 'coordinator', traceSessionId: 'mcts.example', eventClock: 'source_session' };
const event = { collaborationId: 'mcts.example', eventId: 'edge.example', fromSessionId: 'coordinator', toSessionId: 'worker',
  description: 'MCTS worker', observedAt: '2026-12-06T05:12:00.001Z', content: 'checkpoint-lineage',
  fromLocator: { recordType: 'tool', name: 'task', detail: [{ index: 1, finished: true }, null] },
};

test('MCTS upgrades pending collaboration records, retries offline and across old replicas, and keeps delivered history', async t => {
  const stateDir = mkdtempSync(join(tmpdir(), 'mcts-relationship-retry-'));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const pending = join(stateDir, 'pending');
  const delivered = join(stateDir, 'delivered');
  mkdirSync(pending);
  mkdirSync(delivered);
  const createdAt = '2026-12-06T05:12:01.001Z';
  const previous = { version: 1, attempts: 0, nextAttemptAt: 0, createdAt };
  const eventName = relationKey('event', event);
  const sessionName = relationKey('session', binding);
  writeFileSync(join(pending, eventName), JSON.stringify({ ...previous, kind: 'event', body: event }));
  const priorBinding = { ...previous, kind: 'session', body: binding };
  writeFileSync(join(pending, sessionName), JSON.stringify(priorBinding));
  writeFileSync(join(delivered, sessionName), JSON.stringify({ ...priorBinding, deliveredAt: createdAt }));

  const requests: { endpoint: string; body: string; headers: Headers }[] = [];
  let now = Date.parse(createdAt);
  const config = { framework: 'mcts-xgovernor', apiKey: 'mcts-fixture-key', endpoint, stateDir,
    now: () => now, retry: { baseMs: 1, maxMs: 1, jitter: 0 }, fetch: async (url: string, init: RequestInit) => {
      requests.push({ endpoint: url, body: String(init.body), headers: new Headers(init.headers) });
      if (requests.length === 1) throw new Error('offline');
      return new Response('{}', { headers: requests.length === 2 ? {} : accepted });
    },
  };
  const first = new DurableCollaborationOutbox(config);
  assert.equal((await first.flushOnce()).retried, 1);
  assert.equal((await first.flushOnce()).deferred, 1);
  assert.equal(requests.length, 1);
  now += 10;
  const restarted = new DurableCollaborationOutbox(config);
  assert.equal((await restarted.flushOnce()).retried, 1);
  assert.deepEqual(await restarted.status(), { pending: 1, rejected: 0, delivered: 1 });
  now += 10;
  assert.equal((await restarted.flushOnce()).uploaded, 1);
  assert.deepEqual(await restarted.enqueueSession(binding), { queued: false, state: 'delivered' });
  assert.deepEqual(await restarted.enqueueEvent(event), { queued: false, state: 'delivered' });
  assert.deepEqual(await restarted.status(), { pending: 0, rejected: 0, delivered: 2 });
  assert.equal((await new DurableCollaborationOutbox(config).flushOnce()).uploaded, 0);
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.endpoint, endpoint);
    assert.equal(request.headers.get('Authorization'), 'Bearer mcts-fixture-key');
    assert.equal(request.headers.get('Content-Type'), 'application/json');
    assert.equal(request.body, requests[0].body);
  }
  const record = JSON.parse(requests[0].body).resourceLogs[0].scopeLogs[0].logRecords[0];
  assert.equal(record.eventName, 'agent_insight.collaboration.event');
  assert.equal(record.timeUnixNano, '1796533920001000000');
  assert.deepEqual(decodeOtlpValue(record.body), event);
  assert.deepEqual(JSON.parse(readFileSync(join(delivered, eventName), 'utf8')).body, event);
});

test('MCTS outboxes sharing a queue send each OTLP collaboration packet once during concurrent flush', { timeout: 5000 }, async t => {
  const stateDir = mkdtempSync(join(tmpdir(), 'mcts-relationship-concurrent-'));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  let release: () => void = () => {};
  const paused = new Promise<void>(resolve => { release = resolve; });
  let sent: () => void = () => {};
  const started = new Promise<void>(resolve => { sent = resolve; });
  let attempts = 0;
  const config = { framework: 'mcts-xgovernor', apiKey: 'mcts-fixture-key', endpoint, stateDir, fetch: async () => {
    attempts++;
    sent();
    await paused;
    return new Response('{}', { headers: accepted });
  } };
  const first = new DurableCollaborationOutbox(config);
  const second = new DurableCollaborationOutbox(config);
  await first.enqueueSession(binding);
  const flushing = first.flushOnce();
  try {
    await started;
    assert.equal((await second.flushOnce()).acquired, false);
  } finally {
    release();
    await flushing;
  }
  assert.equal(attempts, 1);
  assert.deepEqual(await second.status(), { pending: 0, rejected: 0, delivered: 1 });
});

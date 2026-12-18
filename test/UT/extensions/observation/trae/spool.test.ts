import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { SpoolReader, type SpoolEvent } from '../../../../../extensions/observation/agent-runtimes/trae/src/uploader/spool';

const time = '2026-12-06T02:14:00.000Z';
const scope = 'a'.repeat(64);

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'trae-session-family-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const spool = join(directory, scope);
  const queue = join(spool, 'queue');
  mkdirSync(queue, { recursive: true });
  const file = (sessionId: string) => join(queue, createHash('sha256').update(scope + '\0' + sessionId).digest('hex') + '.jsonl');
  const receipt = (sessionId: string) => file(sessionId).replace(/\.jsonl$/, '.ack');
  const line = (sessionID: string, kind: string, payload: unknown) =>
    JSON.stringify({ t: time, kind, sessionID, payload } satisfies SpoolEvent);
  const enqueue = (sessionId: string, kind: string, payload: unknown) => appendFileSync(file(sessionId), line(sessionId, kind, payload) + '\n');
  return { reader: new SpoolReader(spool), file, receipt, line, enqueue };
}

async function batches(reader: SpoolReader) {
  const result = [];
  for await (const batch of reader.batches()) result.push(batch);
  return result;
}

test('Trae keeps an early nested subagent pending and exports its root family once', async t => {
  const { reader, enqueue, receipt, file } = fixture(t);
  enqueue('grandchild', 'agent.subagent.start', { parent_session_id: 'child' });
  enqueue('grandchild', 'agent.prompt', { query: 'Inspect the value' });
  enqueue('child', 'agent.subagent.start', { parent_session_id: 'root' });
  enqueue('child', 'agent.prompt', { query: 'Read the order' });
  assert.deepEqual(await batches(reader), []);
  assert.equal(existsSync(receipt('child')), false);
  enqueue('root', 'agent.prompt', { query: 'Summarize the order' });
  const ready = await batches(reader);
  assert.equal(ready.length, 1);
  assert.equal(ready[0].rootId, 'root');
  assert.deepEqual([...ready[0].sessions.keys()], ['root', 'child', 'grandchild']);
  assert.deepEqual(ready[0].sessions.get('root')?.subSessions, ['child']);
  assert.deepEqual(ready[0].sessions.get('child')?.subSessions, ['grandchild']);
  assert.ok(ready[0].confirm);
  await ready[0].confirm();
  for (const id of ready[0].sessions.keys()) {
    const { ino, size } = statSync(file(id));
    assert.equal(readFileSync(receipt(id), 'utf8'), ino + ':' + size);
  }
  assert.deepEqual(await batches(reader), []);
});

test('Trae attaches child-only updates to an acknowledged parent and leaves a partial child pending', async t => {
  const { reader, enqueue, receipt, file, line } = fixture(t);
  enqueue('root', 'agent.prompt', { query: 'Summarize the order' });
  const [initial] = await batches(reader);
  assert.ok(initial.confirm);
  await initial.confirm();
  const rootReceipt = readFileSync(receipt('root'), 'utf8');

  enqueue('child', 'agent.subagent.start', { parent_session_id: 'root' });
  const childResult = line('child', 'agent.response', { finalResult: 'Shipped' });
  appendFileSync(file('child'), childResult.slice(0, 30));
  const [partial] = await batches(reader);
  assert.equal(partial.rootId, 'root');
  assert.deepEqual([...partial.sessions.keys()], ['root', 'child']);
  assert.equal(partial.confirm, undefined);
  assert.equal(existsSync(receipt('child')), false);

  appendFileSync(file('child'), childResult.slice(30) + '\n');
  const [complete] = await batches(reader);
  assert.equal(complete.sessions.get('child')?.ends[0]?.payload.finalResult, 'Shipped');
  assert.ok(complete.confirm);
  await complete.confirm();
  assert.equal(readFileSync(receipt('root'), 'utf8'), rootReceipt);
  assert.equal(existsSync(receipt('child')), true);
  assert.deepEqual(await batches(reader), []);
});

test('Trae revises a root with acknowledged descendants still in its family', async t => {
  const { reader, enqueue, receipt } = fixture(t);
  enqueue('root', 'agent.prompt', { query: 'Inspect the order' });
  enqueue('child', 'agent.subagent.start', { parent_session_id: 'root' });
  enqueue('child', 'agent.response', { finalResult: 'Checked' });
  const [first] = await batches(reader);
  assert.ok(first.confirm);
  await first.confirm();
  const childReceipt = readFileSync(receipt('child'), 'utf8');

  enqueue('root', 'agent.response', { finalResult: 'The order shipped' });
  const [changed] = await batches(reader);
  assert.equal(changed.rootId, 'root');
  assert.deepEqual(changed.sessions.get('root')?.subSessions, ['child']);
  assert.ok(changed.confirm);
  await changed.confirm();
  assert.equal(readFileSync(receipt('child'), 'utf8'), childReceipt);
});

test('Trae isolates unrelated sessions and skips a cyclic parent graph', async t => {
  const { reader, enqueue, receipt } = fixture(t);
  enqueue('alpha', 'agent.subagent.start', { parent_session_id: 'beta' });
  enqueue('beta', 'agent.subagent.start', { parent_session_id: 'alpha' });
  enqueue('independent', 'agent.prompt', { query: 'An unrelated task' });
  const result = await batches(reader);
  assert.equal(result.length, 1);
  assert.equal(result[0].rootId, 'independent');
  assert.deepEqual([...result[0].sessions.keys()], ['independent']);
  assert.equal(existsSync(receipt('alpha')), false);
  assert.equal(existsSync(receipt('beta')), false);
});

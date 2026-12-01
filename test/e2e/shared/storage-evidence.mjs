import assert from 'node:assert/strict';
import { readControllerKey, signControllerPayload } from '../../../src/lib/storage-core/controller.ts';

async function coreIdentity(ctx) {
  const { origin } = ctx.storage;
  const headers = { authorization: `Bearer ${ctx.account.apiKey}` };
  const profileResponse = await fetch(`${origin}/v1/auth/me`, { headers, signal: AbortSignal.timeout(15000) });
  assert.equal(profileResponse.status, 200, 'Storage Core could not verify the E2E account');
  const { username, principal_id: principal, workspace_id: workspace } = await profileResponse.json();
  assert.equal(username, ctx.account.username);
  assert.ok(workspace && principal);
  return { origin, headers, username, principal, workspace };
}

async function coreRead(ctx, route, value, controllerPurpose) {
  const { origin, headers: actorHeaders, username, principal, workspace } = await coreIdentity(ctx);
  const body = JSON.stringify({ ...value, ...(route === 'fault-injection' ? { username } : {}) });
  const headers = { ...actorHeaders, 'content-type': 'application/json' };
  if (controllerPurpose) {
    headers['x-storage-controller-proof'] = signControllerPayload(await readControllerKey(ctx.storage.controller), controllerPurpose, principal, workspace, body);
  }
  const query = new URLSearchParams({ workspace_id: workspace });
  const response = await fetch(`${origin}/v1/compat/${route}?${query}`, { method: 'POST', headers, body, signal: AbortSignal.timeout(60000) });
  assert.equal(response.status, 200, `Could not read ${route} evidence from Storage Core`);
  return (await response.json()).value;
}

export async function readCoreTraceSummaries(ctx) {
  const { origin, headers, workspace } = await coreIdentity(ctx);
  const rows = [];
  const visited = new Set();
  let cursor;
  do {
    const query = new URLSearchParams({ workspace_id: workspace, limit: '100', ...(cursor ? { cursor } : {}) });
    const response = await fetch(`${origin}/v1/traces?${query}`, { headers, signal: AbortSignal.timeout(45000) });
    if (!response.ok) throw Object.assign(new Error(`Storage Core Trace list returned ${response.status}`), { status: response.status });
    const page = await response.json();
    assert.ok(Array.isArray(page.items));
    rows.push(...page.items);
    cursor = page.next_cursor;
    assert.ok(!cursor || !visited.has(cursor), 'Storage Core Trace cursor did not advance');
    if (cursor) visited.add(cursor);
  } while (cursor);
  return rows;
}

export async function readExperimentEvidence(ctx, id) {
  const snapshot = await coreRead(ctx, 'experiments', { action: 'read', experiment_id: id });
  assert.equal(snapshot.coverage, 'complete');
  assert.equal(snapshot.experiment.id, id);
  assert.equal(snapshot.experiment.user, ctx.account.username);
  assert.ok(Array.isArray(snapshot.experiment.cases));
  return snapshot;
}

export async function readFrozenSkill(ctx, taskId) {
  assert.ok(taskId, 'Frozen execution task missing');
  const value = await coreRead(ctx, 'platform-control', { action: 'records_read', access: 'request', kind: 'grayscaleTask', ids: [taskId], body: true }, 'platform-control/v1');
  assert.equal(value.rows.length, 1);
  const task = value.rows[0].data;
  assert.equal(task.user, ctx.account.username);
  const config = JSON.parse(task.configJson);
  const snapshot = config.skillSnapshots?.[config.boundSide || 'b'];
  assert.ok(snapshot?.files, 'Executed Skill snapshot missing');
  return snapshot;
}

export async function readFaultRun(ctx, experimentId, clientId) {
  const { experiment } = await readExperimentEvidence(ctx, experimentId);
  assert.ok(experiment.cases.length <= 1, 'Unexpected extra fault case in current experiment');
  const runKey = experiment.cases[0]?.fiRunId;
  if (!runKey) return;
  const { run } = await coreRead(ctx, 'fault-injection', { action: 'read_run', payload: { runKey } }, 'fault-injection/v1');
  if (!run) return;
  assert.equal(run.user, ctx.account.username, 'FI run belongs to another account');
  if (run.workerId || run.status !== 'queued') assert.equal(run.workerId, clientId, 'FI run belongs to another client');
  return run;
}

export async function readRasEvents(ctx, taskId) {
  const result = await coreRead(ctx, 'analytics', { action: 'ras_read', task_ids: [taskId], selection: { limit: 200, order: 'asc' } });
  assert.ok(Array.isArray(result.events));
  assert.equal(result.has_more, false, 'RAS evidence is incomplete');
  assert.ok(result.events.every(event => event.user === ctx.account.username && event.taskId === taskId));
  const check = await coreRead(ctx, 'analytics', { action: 'validate_ras_read', read_token: result.read_token });
  assert.equal(check.scope_fingerprint, result.scope_fingerprint);
  return result.events;
}

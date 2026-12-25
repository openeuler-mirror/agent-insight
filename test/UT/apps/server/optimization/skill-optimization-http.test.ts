import { composeOptimizationCandidates } from '../../../../../apps/server/src/bootstrap/optimization-candidates';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createPlatformOperationsController } from '../../../../../apps/server/src/controllers/foundation/agent-runtime/platform-operations';
import { createAgentBackgroundTaskReader, emptyAgentTaskJournal } from '../../../../../packages/core/foundation/agent-runtime/adapters/background-tasks';
import { createSkillOptimizationController } from '../../../../../apps/server/src/controllers/optimization/skill-optimization';
import { createWorkbenchEvaluationController } from '../../../../../apps/server/src/controllers/evaluation/workbench-evaluation';
import { createWorkbenchEvaluationMock, workbenchMockIds, workbenchMockSkillName, workbenchMockSkillVersions } from '../../../../../packages/core/evaluation/adapters/workbench-evaluation-mock';
import { json, type ProjectRequest } from '../../../../../apps/server/src/http/shared/project-request';
import { ApplicationError, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createWorkbenchWorkspace } from '../../../../../packages/core/optimization/application/workbench-workspace';
import { createSkillGeneratorMock } from '../../../../../packages/core/optimization/adapters/skill-generator-mock';
import { missing } from '../../../../../packages/core/optimization/validation/skill-workspace-input';
import { createSkillOptimizationMock } from '../../../../../packages/core/optimization/adapters/skill-optimization-mock';
import { createSkillOptimizationSessions } from '../../../../../packages/core/optimization/application/skill-optimization-sessions';
import type { StoredOptimizationSession } from '../../../../../packages/core/optimization/interfaces/internal/skill-optimization-sessions';

test('team candidates cannot reuse a single-agent score or override the source to publish', async () => {
  const context = { projectId: 'project', workspaceId: 'project', requestId: 'test', principalId: 'owner' };
  const entry = { id: 'candidate', sourceExperimentId: 'cluster', name: 'collect', baseVersion: 1,
    base: { digest: 'sha256:' + 'a'.repeat(64) }, original: { 'SKILL.md': 'original' }, files: { 'SKILL.md': 'updated' },
    status: 'retest_passed', retest: { passed: true } };
  const { candidates, retestFromSource } = composeOptimizationCandidates({
    sessions: {}, comparison: { compare: assert.fail }, records: { async get() { return entry; } },
    async readExperimentPlan(scope: typeof context, id: string) {
      assert.equal(scope.principalId, context.principalId);
      assert.equal(id, 'cluster');
      return { mode: 'device_execute_then_score', collaboration: { mode: 'team', assetRef: { kind: 'swarm_skill', name: 'audit' } } };
    },
  } as unknown as Parameters<typeof composeOptimizationCandidates>[0]);
  const blocked = (e: unknown) => e instanceof ApplicationError && e.definition.code === 'OPTIMIZATION_TEAM_RETEST_REQUIRED';
  await assert.rejects(retestFromSource(context, entry as Parameters<typeof retestFromSource>[1]), blocked);
  await assert.rejects(candidates.retestCandidate(context, entry.name, entry.id), blocked);
  await assert.rejects(candidates.retestWithPlan(context, entry.id, {} as never, 'key'), blocked);
  await assert.rejects(candidates.publishCandidate(context, entry.name, entry.id), blocked);
});

test('the skill library supports upload, versioning, file reads, Flow and archive download', async t => {
  const call = await harness(t);
  const initial = await call('/skills?search=optimization');
  assert.equal(initial.items[0].name, 'optimization-mock-example');
  const folder = new FormData();
  folder.append('paths', 'orders/SKILL.md');
  folder.append('files', new File(['# Orders\n\n1. Check order status.'], 'SKILL.md'));
  folder.append('paths', 'orders/examples/demo.md');
  folder.append('files', new File(['Example file.'], 'demo.md'));
  const registered = await call('/skills/upload', 'POST', folder, 201);
  assert.equal(registered.name, 'orders');
  assert.equal(registered.version, 1);
  assert.equal((await call('/skills/orders/versions/1/files/examples%2Fdemo.md')).content, 'Example file.');
  assert.equal((await call('/skills/orders/versions/1/parse-flow')).parsed, false);
  assert.ok((await call('/skills/orders/versions/1/parse-flow', 'POST', {})).flow.steps.length);
  const download = await call('/skills/orders/versions/1/download');
  assert.equal(download.readUInt32LE(0), 0x04034b50);
  const second = await call('/skills/orders/versions', 'POST', { content: '# Revised\n\n1. Check order ID.' }, 201);
  assert.equal(second.version, 2);
  await call('/skills/orders/activate', 'POST', { version: 2 });
  assert.equal((await call('/skills/by-name?name=orders')).activeVersion, 2);
  await call('/skills/orders/versions/2', 'DELETE', undefined, 409);
  assert.equal((await call('/skills/by-name?name=orders', 'GET', undefined, 404, 'other')).code, 'OPTIMIZATION_RESOURCE_NOT_FOUND');
});

test('the optimization session edits a plan, streams a draft and applies a new Skill version', async t => {
  const call = await harness(t);
  const skillName = 'optimization-mock-example';
  const { session } = await call('/skill-opt/sessions', 'POST', { skillName, baseVersion: 1 }, 201);
  const at = '/skill-opt/sessions/' + session.id;
  assert.equal((await call(at, 'PATCH', { title: 'Review changes' })).session.title, 'Review changes');
  const { plan } = await call('/skill-opt/plan', 'POST', { sessionId: session.id, skillName, baseVersion: 1 });
  const item = plan.items[0];
  assert.ok(item.id);
  assert.equal((await call('/skill-opt/plan/items/' + item.id, 'PATCH', { route: 'reference' })).item.route, 'reference');
  const stream = await call('/skill-opt/chat', 'POST', {
    threadId: session.id, planId: plan.id, userFeedback: 'Handle missing order identifiers.', skillName, baseVersion: 1,
  });
  const event = stream.trim().split('\n\n').map((row: string) => JSON.parse(row.slice(6))).at(-1);
  assert.equal(event.mode, 'done');
  const { iteration } = await call(at + '/iterations', 'POST', event.payload.draft, 201);
  const result = await call(at + '/iterations/' + iteration.draftNumber + '/apply', 'POST', {});
  const again = await call(at + '/iterations/' + iteration.draftNumber + '/apply', 'POST', {});
  assert.equal(result.version.version, 2);
  assert.deepEqual(result, again);
  assert.equal((await call('/skills/' + skillName + '/versions/2')).content.includes('Handle missing'), true);
  assert.equal((await call(at)).session.messages.length, 2);
  assert.equal((await call(at, 'GET', undefined, 404, 'other')).code, 'OPTIMIZATION_RESOURCE_NOT_FOUND');
  await call(at, 'DELETE', undefined, 204);
  assert.equal((await call('/skill-sessions?kind=opt&skillName=' + skillName + '&baseVersion=1')).sessions.length, 0);
});

test('executing a confirmed optimization plan does not require additional feedback', async t => {
  const call = await harness(t);
  const skillName = 'optimization-mock-example';
  const { session } = await call('/skill-opt/sessions', 'POST', { skillName, baseVersion: 1 }, 201);
  const { plan } = await call('/skill-opt/plan', 'POST', { sessionId: session.id, skillName, baseVersion: 1 });
  const input = { threadId: session.id, skillName, baseVersion: 1, userFeedback: '' };
  assert.equal((await call('/skill-opt/chat', 'POST', input, 400)).code, 'OPTIMIZATION_INVALID_REQUEST');
  const stream = await call('/skill-opt/chat', 'POST', { ...input, planId: plan.id });
  const event = stream.trim().split('\n\n').map((row: string) => JSON.parse(row.slice(6))).at(-1);
  assert.equal(event.mode, 'done');
  assert.ok(event.payload.draft.summary.trim());
  assert.deepEqual(event.payload.draft.appliedPlanItemIds, [plan.items[0].id]);
  const saved = await call('/skill-opt/sessions/' + session.id + '/iterations', 'POST', event.payload.draft, 201);
  assert.equal(saved.iteration.draftNumber, 1);
});

test('disconnecting an optimization request aborts its work and keeps the session reusable', async t => {
  const entered = Promise.withResolvers<AbortSignal | undefined>();
  const stopped = Promise.withResolvers<void>();
  let hold = true;
  const call = await harness(t, { async beforeOptimizationChat(signal) {
    if (!hold) return;
    entered.resolve(signal);
    if (signal && !signal.aborted) await once(signal, 'abort', { signal: AbortSignal.timeout(2000) });
    stopped.resolve();
    signal?.throwIfAborted();
  } });
  const skillName = 'optimization-mock-example';
  const { session } = await call('/skill-opt/sessions', 'POST', { skillName, baseVersion: 1 }, 201);
  const input = { threadId: session.id, skillName, baseVersion: 1, userFeedback: 'Handle missing identifiers.' };
  const disconnect = new AbortController();
  t.after(() => disconnect.abort());
  const request = assert.rejects(call('/skill-opt/chat', 'POST', input, 200, 'owner', { signal: disconnect.signal }), { name: 'AbortError' });
  const workerSignal = await entered.promise;
  disconnect.abort();
  await request;
  try {
    assert.ok(workerSignal, 'optimization receives the connection cancellation signal');
    await stopped.promise;
    assert.equal(workerSignal.aborted, true);
  } finally {
    hold = false;
  }
  const path = '/skill-opt/sessions/' + session.id;
  const after = (await call(path)).session;
  assert.deepEqual(after.messages, []);
  assert.deepEqual(after.iterations, []);
  assert.match(await call('/skill-opt/chat', 'POST', input), /"mode":"done"/);
  assert.equal((await call(path)).session.messages.length, 2);
});

test('an optimization model that completes after cancellation cannot append a late reply', async () => {
  const catalog = createSkillOptimizationMock({});
  let saved: StoredOptimizationSession;
  let updates = 0;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const skillName = 'optimization-mock-example';
  const service = createSkillOptimizationSessions({
    projectId: 'example',
    catalog,
    records: {
      async list() { return []; },
      async insert(_, value) { saved = value; },
      async read() { return saved; },
      async update(_, __, change) {
        updates++;
        return change(saved, async () => { throw new Error('Unexpected publication'); });
      },
      async remove() { throw new Error('Unexpected removal'); },
    },
    inspect: () => ({ issues: [], redacted: new Map(), highIssueCount: 0 }),
    resolution: () => { throw new Error('Unexpected resolution'); },
    async bindCompletion() { return async () => {
      entered.resolve();
      await release.promise;
      return JSON.stringify({ summary: 'Clearer output.', edits: [] });
    };
    },
  });
  const context = { projectId: 'example', workspaceId: 'example', principalId: 'owner', requestId: 'test' };
  const session = await service.openSession(context, skillName, 1);
  const disconnect = new AbortController();
  const settled = assert.rejects(service.chat({ ...context, signal: disconnect.signal }, {
    threadId: session.id, skillName, baseVersion: 1, userFeedback: 'Describe the output.',
  }), { name: 'AbortError' });
  await entered.promise;
  disconnect.abort();
  release.resolve();
  await settled;
  assert.equal(updates, 0);
  assert.deepEqual((await service.getSession(context, session.id)).messages, []);
});

test('a workbench static repair publishes a catalog version without activating it', async t => {
  const call = await harness(t, { immediateWorkbench: true });
  const name = workbenchMockSkillName;
  const sessionId = workbenchMockIds.session + 'static-repair';
  const scopedCall = (path: string, options = {}) => call(path, undefined, undefined, undefined, undefined, options);
  const evaluations = '/skill-workbench/skills/' + name + '/versions/2/evaluations';
  await call(evaluations, 'POST', { sessionId, formalAsset: false }, 200, 'owner', { module: 'evaluation' });
  const { evaluation } = await scopedCall(evaluations + '?sessionId=' + sessionId, { module: 'evaluation' });
  const { optSessionId } = await call('/skill-workbench/sessions/' + sessionId + '/optimization', 'POST',
    { action: 'repair-static-quality', staticEvaluationId: evaluation.id }, 202);
  const candidates = '/skill-workbench/skills/' + name + '/optimizations';
  const path = candidates + '/' + optSessionId + '/publish';
  const confirmation = { confirmed: true, verificationMode: 'external', activate: false };
  await call(path, 'POST', { ...confirmation, activate: true }, 400);
  const publications = await Promise.all([call(path, 'POST', confirmation), call(path, 'POST', confirmation)]);
  assert.deepEqual(publications[0], publications[1]);
  const { version } = publications[0];
  assert.equal(version.version, 3);
  const skill = await call('/skills/by-name?name=' + name);
  assert.equal(skill.activeVersion, 1);
  assert.deepEqual(skill.versions.map((item: { version: number }) => item.version), [3, 2, 1]);
  const published = await call('/skills/' + name + '/versions/3?includeFiles=true');
  assert.match(published.content, /the order cannot be found/);
  assert.equal(published.activeVersion, 1);
  assert.equal(skill.versions[0].externalVerification.status, 'pending');
  const verify = '/skills/' + name + '/versions/3/verification';
  const activate = '/skills/' + name + '/activate';
  await call(activate, 'POST', { version: 3 }, 409);
  await call(verify, 'POST', { result: 'failed', note: 'external runner failed' }, 404, 'other');
  assert.equal((await call(verify, 'POST', { result: 'failed', note: 'external runner failed' })).externalVerification.status, 'failed');
  await call(activate, 'POST', { version: 3 }, 409);
  await call(verify, 'POST', { result: 'invalid' }, 400);
  await call(verify, 'POST', { result: 'passed', note: 'a'.repeat(2001) }, 400);
  const approved = await call(verify, 'POST', { result: 'passed', note: ' external runner passed ' });
  assert.equal(approved.externalVerification.status, 'passed');
  assert.equal(approved.externalVerification.note, 'external runner passed');
  assert.equal(approved.externalVerification.verifiedBy, 'owner');
  assert.ok(approved.externalVerification.verifiedAt);
  assert.equal((await call('/skills/by-name?name=' + name)).activeVersion, 1);
  await call(activate, 'POST', { version: 3 });
  assert.equal((await call('/skills/by-name?name=' + name)).activeVersion, 3);
  await call(verify, 'POST', { result: 'failed' }, 409);
  await call('/skills/' + name + '/versions/2/verification', 'POST', { result: 'passed' }, 409);
  const { records } = await call(candidates + '?version=2&sessionId=' + sessionId);
  assert.equal(records[0].status, 'published');
  assert.equal(records[0].publishedVersion, 3);
  await call(candidates + '/' + optSessionId + '/abandon', 'POST', {}, 409);
  await call(candidates + '/' + optSessionId + '/retest', 'POST', {}, 409);
  await call(path, 'POST', confirmation, 404, 'other');
});

async function harness(t: Parameters<Parameters<typeof test>[1]>[0], { immediateWorkbench = false, beforeOptimizationChat }: {
  immediateWorkbench?: boolean;
  beforeOptimizationChat?: (signal?: AbortSignal) => Promise<void>;
} = {}) {
  const catalog = createSkillOptimizationMock({ additionalSkills: [workbenchMockSkillVersions], async readDiagnosis(context, id) {
    if (id !== 'diag-owned' || context.principalId !== 'owner') throw missing();
    return { state: 'completed', findings: [{ explanation: 'Ask for the order ID when it is unavailable.' }] };
  } });
  const generator = createSkillGeneratorMock(catalog, {
    interactionFixtures: true,
    async readSettings(context) {
      return { configs: [{ id: 'model-owner', name: 'Owner model' }], webSearchAvailable: context.principalId === 'owner' };
    },
  });
  const authorize: ProjectRequest = async (req, projectId, requestId) => ({
    projectId, requestId, workspaceId: projectId, principalId: req.headers['x-test-user'] === 'other' ? 'other' : 'owner',
  });
  const controller = createSkillOptimizationController(beforeOptimizationChat ? {
    ...catalog,
    async chat(context, command) {
      await beforeOptimizationChat(context.signal);
      return catalog.chat(context, command);
    },
  } : catalog, authorize, 512 * 1024, generator);
  const workbenchService = createWorkbenchEvaluationMock({
    ...(immediateWorkbench && { delayMs: 0 }),
    readCatalogVersion: catalog.getVersion,
    publishRepairVersion: catalog.publishFilesForExternalVerification,
  });
  const workbench = createWorkbenchEvaluationController(workbenchService, authorize, 512 * 1024, {
    ids: workbenchMockIds, skillName: workbenchMockSkillName, workspace: createWorkbenchWorkspace(workbenchService, catalog, generator),
  });
  const platformOperations = createPlatformOperationsController({
    background: createAgentBackgroundTaskReader({ read: async () => emptyAgentTaskJournal() }),
    replyToGenerator: generator.reply,
  }, authorize, 512 * 1024);
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://local');
    void platformOperations(req, res, url, 'test').then(handled => handled || workbench(req, res, url, 'test'))
      .then(handled => handled || controller(req, res, url, 'test')).then(handled => {
      if (!handled) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const status = error instanceof ApplicationError ? httpStatusForError(error.definition.category) : 500;
      json(res, status, { code: error instanceof ApplicationError ? error.definition.code : error.code, message: error.message });
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port + '/v1/projects/example/';
  return async (path: string, method = 'GET', body?: unknown, expected = 200, principal = 'owner', { module = 'optimization', platform = false, raw = false, key = 'test-' + path.replace(/[^a-z0-9-]/gi, '-'), signal = undefined as AbortSignal | undefined } = {}) => {
    const form = body instanceof FormData;
    const res = await fetch(platform ? 'http://127.0.0.1:' + address.port + '/v1/platform' + path : origin + module + path, {
      method, signal, body: form ? body : body === undefined ? undefined : JSON.stringify(body),
      headers: { 'x-test-user': principal, 'Idempotency-Key': key, ...(body !== undefined && !form && { 'content-type': 'application/json' }) },
    });
    assert.equal(res.status, expected, method + ' ' + path + ' ' + (res.status === expected ? '' : await res.text()));
    if (raw) return res;
    const content = res.headers.get('content-type');
    if (content?.startsWith('application/json')) return res.json();
    if (content?.startsWith('application/zip')) return Buffer.from(await res.arrayBuffer());
    return res.text();
  };
}

test('candidate lifecycle computes the diff, checks retest before publication and does not activate automatically', async t => {
  const call = await harness(t);
  const name = 'optimization-mock-example';
  const { session } = await call('/skill-opt/sessions', 'POST', { skillName: name, baseVersion: 1 }, 201);
  const path = '/skill-workbench/skills/' + name + '/optimizations';
  const { fileContents } = await call('/skills/' + name + '/versions/1?includeFiles=true');
  const { record } = await call(path, 'POST', {
    sessionId: session.id, baseVersion: 1, summary: 'Address the missing identifier', sourceKind: 'user',
    candidateFiles: { ...fileContents, 'SKILL.md': fileContents['SKILL.md'] + '\nAsk for an identifier if absent.\n' },
  }, 201);
  assert.equal(record.diff.length, 1);
  const candidate = path + '/' + record.id;
  const confirmation = { confirmed: true, verificationMode: 'external', activate: false };
  await call(candidate + '/publish', 'POST', confirmation, 409);
  assert.equal((await call(candidate + '/retest', 'POST', {})).passed, true);
  assert.equal((await call(candidate + '/publish', 'POST', confirmation)).version.version, 2);
  assert.equal((await call('/skills/by-name?name=' + name)).activeVersion, 1);
  await call(candidate + '/abandon', 'POST', {}, 409);
});

test('generator chat persists a workspace that can be edited, attached and published', async t => {
  const call = await harness(t);
  const base = '/skill-generator';
  const { session } = await call(base + '/sessions', 'POST', { title: 'Calendar review' }, 201);
  const attachment = new FormData();
  attachment.set('threadId', session.id);
  attachment.append('files', new File(['Reference context'], 'reference.txt', { type: 'text/plain' }));
  assert.equal((await call(base + '/attachments', 'POST', attachment)).items[0].name, 'reference.txt');
  const chat = await call(base + '/chat', 'POST', { threadId: session.id, message: 'Write instructions for reviewing a calendar.' });
  assert.match(chat, /"mode":"done"/);
  const query = '?threadId=' + session.id + '&path=' + encodeURIComponent('/workspace/SKILL.md');
  const file = await call(base + '/files/content' + query);
  assert.match(file.content, /reviewing a calendar/);
  await call(base + '/files/content', 'PUT', { threadId: session.id, path: file.path, content: file.content + '\nReview notes.', previousModifiedAt: file.modified_at });
  await call(base + '/files/content', 'PUT', { threadId: session.id, path: file.path, content: 'overwrite', previousModifiedAt: file.modified_at }, 409);
  const published = await call('/skills/publish', 'POST', { sessionId: session.id });
  assert.ok(published.isNewSkill);
  assert.match((await call('/skills/' + published.skill.name + '/versions/1')).content, /Review notes/);
  assert.equal((await call(base + '/sessions/' + session.id, 'GET', undefined, 404, 'other')).code, 'OPTIMIZATION_RESOURCE_NOT_FOUND');
});

test('generator settings use project model choices, scenario and available web search', async t => {
  const call = await harness(t);
  const base = '/skill-generator';
  const { session } = await call(base + '/sessions', 'POST', { title: 'Operations example' }, 201);
  const message = { threadId: session.id, message: 'Generate an operations guide' };
  const settings = { modelConfigId: 'model-owner', scenario: 'ops', webSearchEnabled: true };
  await call(base + '/chat', 'POST', { ...message, modelConfigId: 'unknown-model' }, 400);
  await call(base + '/chat', 'POST', { ...message, scenario: 'unknown-scenario' }, 400);
  await call(base + '/chat', 'POST', { ...message, webSearchEnabled: 'true' }, 400);
  await call(base + '/chat', 'POST', { ...message, ...settings });
  assert.deepEqual((await call(base + '/sessions/' + session.id)).session.settings, settings);
  await call(base + '/chat', 'POST', { ...message, ...settings });
  await call(base + '/chat', 'POST', { ...message, ...settings, scenario: 'general' }, 409);
  const other = await call(base + '/sessions', 'POST', { title: 'Basic example' }, 201, 'other');
  await call(base + '/chat', 'POST', { threadId: other.session.id, message: 'No search credential', webSearchEnabled: true }, 409, 'other');
});

test('generator mock streams questions and permission prompts through the existing reply route', async t => {
  const call = await harness(t);
  const base = '/skill-generator';
  const { session } = await call(base + '/sessions', 'POST', { title: 'Interactive example' }, 201);
  for (const kind of ['question', 'permission'] as const) {
    const body = { threadId: session.id, message: '[mock:' + kind + '] Draft a guide.' };
    const stream = await call(base + '/chat', 'POST', body, 200, 'owner', { raw: true, key: kind }) as Response;
    const reader = stream.body!.getReader();
    let collected = '';
    try {
      while (!collected.includes('"mode":"' + kind + '"')) {
        const { value, done } = await reader.read();
        assert.equal(done, false, collected);
        collected += new TextDecoder().decode(value);
      }
      const event = collected.split('\n\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6))).find(item => item.mode === kind);
      assert.ok(event.payload.requestId);
      const input = { projectId: 'example', scope: { kind: 'generator', sessionId: session.id }, kind,
        requestId: event.payload.requestId, reply: kind === 'question' ? [['Concise']] : 'reject' };
      const options = { platform: true, key: 'reply-' + kind };
      await call('/agent/respond', 'POST', input, 404, 'other', options);
      assert.equal((await call('/agent/respond', 'POST', input, 200, 'owner', options)).success, true);
      assert.equal((await call('/agent/respond', 'POST', input, 200, 'owner', options)).success, true);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        collected += new TextDecoder().decode(value);
      }
      assert.match(collected, /"mode":"done"/);
      assert.ok(collected.includes('"mode":"' + kind + '_answered"'));
    } finally {
      await reader.cancel();
    }
  }
});

test('workbench upload binds a draft and publication registers its files in the same catalog', async t => {
  const call = await harness(t);
  const { session } = await call('/skill-workbench/sessions', 'POST', { title: 'New Workbench' }, 201);
  const at = '/skill-workbench/sessions/' + session.id;
  const folder = new FormData();
  folder.append('paths', 'notes/SKILL.md');
  folder.append('files', new File(['# Notes\n\n1. Review the meeting agenda.'], 'SKILL.md'));
  const staged = await call(at + '/upload', 'POST', folder);
  assert.equal(staged.session.source, 'uploaded');
  assert.equal(staged.session.workVersion, 0);
  const published = await call(at + '/publish', 'POST', { confirmed: true });
  assert.equal(published.session.source, 'management');
  assert.equal(published.session.workVersion, 1);
  assert.equal((await call('/skills/by-name?name=notes')).activeVersion, 1);
  const start = await call(at + '/optimization', 'POST', {});
  assert.equal(start.session.optSessionId, start.optSessionId);
  assert.equal((await call('/skill-opt/sessions/' + start.optSessionId)).session.skillName, 'notes');
  const registered = await call(at + '/tasks', 'POST', { type: 'optimization', skillName: 'notes', version: 1 }, 201);
  assert.equal((await call(at + '/optimization', 'POST', { action: 'cancel', taskId: registered.task.id })).status, 'cancelled');
  assert.equal((await call(at)).session.tasks[0].status, 'cancelled');
});

test('enterprise Skill sync imports a named mock version on first sync and reuses it on another sync', async t => {
  const call = await harness(t);
  assert.equal((await call('/skills/sync-enterprise')).enabled, true);
  const imported = await call('/skills/sync-enterprise', 'POST');
  assert.equal(imported.successCount, 1);
  const { skillName, version } = imported.results[0];
  const second = await call('/skills/sync-enterprise', 'POST');
  assert.deepEqual(second, imported);
  assert.equal((await call('/skills/by-name?name=' + skillName)).activeVersion, version);
  assert.deepEqual((await call('/skills/sync-enterprise')).lastResult, imported);
});

test('diagnosis-based candidate ties the exact catalog version to a retest and reuses idempotent requests', async t => {
  const call = await harness(t);
  const name = 'optimization-mock-example';
  const { skill } = await call('/skills/' + name + '/versions/1');
  await call('/candidates', 'POST', { diagnosisId: 'other', skill }, 404);
  const { id } = await call('/candidates', 'POST', { diagnosisId: 'diag-owned', skill }, 201);
  assert.equal((await call('/candidates', 'POST', { diagnosisId: 'diag-owned', skill }, 201)).id, id);
  const asset = { id: 'mock-ret-test-dataset', revision: '1', digest: 'sha256:' + 'a'.repeat(64) };
  const retest = { plan: { mode: 'execute_then_score', dataset: asset, executionTarget: 'local-mock', evaluators: [{ key: 'fixture', version: '1' }] } };
  const path = '/candidates/' + id + '/retests';
  const run = await call(path, 'POST', retest, 202);
  assert.equal((await call(path, 'POST', retest, 202)).id, run.id);
  assert.equal((await call('/skill-workbench/skills/' + name + '/optimizations?version=1')).records[0].status, 'retest_passed');
  await call(path, 'POST', retest, 404, 'other');
});

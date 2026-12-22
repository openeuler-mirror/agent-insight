
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createEvaluationStopController, createTrajectoryEvaluationController } from '../../../../../apps/server/src/controllers/evaluation/trajectory-evaluation';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createTrajectoryEvaluationMock } from '../../../../../packages/core/evaluation/adapters/trajectory-evaluation-mock';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

test('independent trajectory REST supports writes, idempotency, readback and project-scoped authorization', async () => {
  const project = 'trajectory-test';
  const token = 'trajectory-local-test-token-1';
  let now = 1_000_000;
  const mock = createTrajectoryEvaluationMock({ now: () => now, pendingMs: 100, runningMs: 200 });
  const authorize = createProjectAccess(createBootstrapAccess({ projectId: project, token, principalId: 'user-test' }));
  const logs: unknown[] = [];
  const reporter = createErrorReporter({ log(...args) { logs.push(args); } });
  const controller = createTrajectoryEvaluationController(mock, authorize);
  const stop = createEvaluationStopController([mock], authorize);
  const server = createServer((req, res) => {
    const requestId = 'test-request';
    const route = new URL(req.url ?? '/', 'http://local');
    void stop(req, res, route, requestId).then(matched => matched || controller(req, res, route, requestId)).then(matched => {
      if (!matched) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const { category, response } = reporter.capture(error, { requestId, module: 'evaluation', instanceId: 'test' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = (path: string, projectId = project) => 'http://127.0.0.1:' + address.port + '/v1/projects/' + projectId + '/evaluation/trajectory' + path;
  const headers = { Authorization: 'Bearer ' + token };
  const stopUrl = url('').replace(/\/trajectory$/, '/terminate-all');
  const draft = { taskTitle: '独立轨迹', skillName: 'example', skillVersion: 0, evaluators: ['trajectory'],
    input: { mode: 'traces', taskIds: ['task-1'] } };

  try {
    const unauthenticated = await fetch(url('/runs'));
    assert.equal(unauthenticated.status, 401);
    const denied = await fetch(url('/runs', 'another-project'), { headers });
    assert.equal(denied.status, 403);
    const invalidQuery = await fetch(url('/runs?skillVersion=-1'), { headers });
    assert.equal(invalidQuery.status, 400);
    const malformed = await fetch(url('/run'), {
      headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': 'sample' }, method: 'POST',
      body: JSON.stringify({ taskTitle: 'Missing required fields' }),
    });
    assert.equal(malformed.status, 400);
    const error = await malformed.json();
    assert.equal(error.request_id, 'test-request');
    assert.ok(error.code && error.error_id);

    async function submit(body: object, key: string) {
      return fetch(url('/run'), {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(body),
      });
    }
    const accepted = await submit(draft, 'score-once');
    assert.equal(accepted.status, 202);
    const { evaluatorRunId } = await accepted.json();
    assert.ok(evaluatorRunId);
    assert.equal((await (await submit(draft, 'score-once')).json()).evaluatorRunId, evaluatorRunId);
    assert.equal((await submit({ ...draft, taskTitle: 'Different request' }, 'score-once')).status, 409);

    const listed = await fetch(url('/runs?skillName=example&skillVersion=0'), { headers });
    assert.equal(listed.status, 200);
    const { runs } = await listed.json();
    assert.deepEqual(runs.map((item: { runId: string }) => item.runId), [evaluatorRunId]);
    const results = async () => (await (await fetch(url('/results?runId=' + evaluatorRunId), { headers })).json()).results;
    const [pending] = await results();
    assert.equal(pending.taskId, 'task-1');
    assert.equal(pending.status, 'pending');
    const second = await (await submit({ ...draft, input: { mode: 'traces', taskIds: ['task-2'] } }, 'cancel-once')).json();
    const scope = { projectId: project, principalId: 'other', requestId: 'other' };
    const separate = await mock.submit(scope, { ...draft, input: { mode: 'traces', taskIds: ['other-task'] } }, 'other-once');
    now += 350;  // Complete the first two rows, then add one pending row.
    const active = await (await submit({ ...draft, input: { mode: 'traces', taskIds: ['task-3'] } }, 'cancel-next')).json();
    const isolated = await mock.submit(scope, { ...draft, input: { mode: 'traces', taskIds: ['isolated-task'] } }, 'isolated-once');
    const stopped = await fetch(stopUrl, { method: 'POST', headers });
    assert.equal(stopped.status, 200);
    assert.deepEqual(await stopped.json(), { ok: true, cancelledEvalRows: 1, abortedEvalRuns: 1, abortedBatchRuns: 0, resetCases: 0, killedOpencode: 0 });
    assert.equal((await (await fetch(url('/results?runId=' + active.evaluatorRunId), { headers })).json()).results[0].status, 'cancelled');
    assert.equal((await mock.listResults(scope, { runId: isolated.evaluatorRunId })).results[0].status, 'pending');
    assert.equal((await mock.listResults(scope, { runId: separate.evaluatorRunId })).results[0].status, 'done');
    assert.equal((await (await fetch(url('/results?runId=' + second.evaluatorRunId), { headers })).json()).results[0].status, 'done');
    assert.equal((await (await fetch(stopUrl, { method: 'POST', headers })).json()).cancelledEvalRows, 0);

    now += 350;
    const found = await fetch(url('/results/' + pending.id), { headers });
    assert.equal(found.status, 200);
    assert.equal((await found.json()).status, 'done');
    const removed = await fetch(url('/results?runId=' + evaluatorRunId + '&resultId=' + pending.id), { method: 'DELETE', headers });
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { deleted: 1 });
    assert.deepEqual(await results(), []);

    const enableWatch = await fetch(url('/run'), { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ evaluatorRunId, autoWatch: false }),
    });
    assert.equal(enableWatch.status, 200);
    assert.equal((await enableWatch.json()).autoWatch, false);
    const deleted = await fetch(url('/runs?runId=' + evaluatorRunId), { method: 'DELETE', headers });
    assert.equal(deleted.status, 200);
    assert.ok(logs.length >= 4);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

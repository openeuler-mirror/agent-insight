import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createEvaluatorSkillRunner } from '../../../../../apps/server/src/controllers/evaluation/evaluator-skill-runner';
import { createEvaluatorSkillTool } from '../../../../../packages/core/evaluation/adapters/evaluator-skill-runtime';
import { evaluatorSkillRunnerPath } from '../../../../../packages/core/evaluation/interfaces/evaluator-skill-runner';
import { judgeCustomTrajectory } from '../../../../../packages/core/evaluation/application/trajectory-custom-evaluators';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { ArtifactStore } from '../../../../../packages/core/foundation/storage/interfaces/artifacts/store';

test('custom evaluator reads its frozen bundle and scores with output from the authenticated Skill runner', async t => {
  const token = randomUUID();
  const files = [
    { path: 'references/rules.txt', bytes: Buffer.from('Frozen attachment').toString('base64') },
    { path: 'scripts/verify.py', bytes: Buffer.from('print("Verified by script")').toString('base64') },
  ];
  const bundle = { projectId: 'fixture', id: 'fixture', revision: '1', digest: 'sha256:' + 'a'.repeat(64), sizeBytes: 100 };
  const artifacts = { async *read() { yield Buffer.from(JSON.stringify(files)); } } as ArtifactStore;
  let runs = 0;
  const server = createEvaluatorSkillRunner(token, async request => {
    runs++;
    assert.deepEqual(request.files, files);
    assert.equal(request.path, 'scripts/verify.py');
    assert.equal(JSON.parse(request.input).datasetInput, 'Order status');
    return 'Verified by script\n';
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port;
  const denied = await fetch(url + evaluatorSkillRunnerPath, { method: 'POST' });
  assert.equal(denied.status, 401);
  const invalid = await fetch(url + evaluatorSkillRunnerPath, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ files, path: 'scripts/../verify.py', input: '{}' }),
  });
  assert.equal(invalid.status, 422);
  const tool = createEvaluatorSkillTool(artifacts, { url, token, requireRemote: true });
  const context = { projectId: 'fixture', workspaceId: 'fixture', principalId: 'fixture', requestId: 'test' };
  const scored = await judgeCustomTrajectory(context, {
    id: 'rubric', name: 'Rubric', version: '1', systemPrompt: 'Check the pinned Skill.',
    skills: [{ name: 'checks', rubric: 'Use the script', bundle }],
  }, { datasetInput: 'Order status', actualOutput: 'Shipped' }, async (ctx, _prompt, _model, _system, tools) => {
    const call = (i: number, path: string) => tools![i].invoke(ctx, { skill: 'checks', path }, { readOnly: false });
    assert.equal((await call(0, 'references/rules.txt')).output, 'Frozen attachment');
    assert.equal((await call(1, 'scripts/verify.py')).output, 'Verified by script\n');
    return '{"score":85,"reason":"Verified by script"}';
  }, tool);
  assert.equal(runs, 1);
  assert.equal(scored.score, 0.85);
  assert.equal(scored.reason, 'Verified by script');
  const noRunner = createEvaluatorSkillTool(artifacts, { requireRemote: true });
  assert.equal(await noRunner(context, bundle, 'read', 'references/rules.txt', '{}'), 'Frozen attachment');
  await assert.rejects(noRunner(context, bundle, 'run', 'scripts/verify.py', '{}'),
    error => error instanceof ApplicationError && error.definition.code === 'TRAJECTORY_SKILL_TOOL_UNAVAILABLE');
});

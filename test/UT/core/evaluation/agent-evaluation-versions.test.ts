import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAgentEvaluationVersions } from '../../../../packages/core/evaluation/application/agent-evaluation-versions';
import type { AgentEvaluationVersionState } from '../../../../packages/core/evaluation/interfaces/internal/agent-evaluation-versions';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';

const context = { projectId: 'demo', workspaceId: 'demo', principalId: 'owner', requestId: 'request' };

function fixture() {
  const documents = new Map<string, AgentEvaluationVersionState>();
  return createAgentEvaluationVersions(agent => ({
    async read(scope) {
      return documents.get(JSON.stringify([scope.projectId, scope.principalId, agent])) ?? [];
    },
    async update(scope, apply) {
      const key = JSON.stringify([scope.projectId, scope.principalId, agent]);
      const next = apply(documents.get(key) ?? []);
      documents.set(key, next);
      return next;
    },
  }), () => new Date('2026-01-01T02:00:00.000Z'));
}

test('publishes immutable versions after the baseline and keeps the registration retry idempotent', async () => {
  const service = fixture();
  const identity = { platform: 'XIAOO', agentName: ' defaultAgent ' };
  const [baseline] = (await service.listVersions(context, identity)).versions;
  assert.equal(baseline.revision, '1');
  assert.equal(baseline.source, 'baseline');
  const first = await service.registerVersion(context, { ...identity, note: ' Update prompts ', externalVersion: 'v4' }, 'register-1');
  assert.deepEqual(await service.registerVersion(context, {
    platform: 'xiaoo', agentName: 'xiaoo', note: 'Update prompts', externalVersion: 'v4',
  }, 'register-1'), first);
  assert.equal(first.revision, '2');
  assert.equal(first.note, 'Update prompts');
  assert.equal(first.externalVersion, 'v4');
  assert.equal(first.registeredAt, '2026-01-01T02:00:00.000Z');
  assert.equal(first.id, baseline.id);
  assert.notEqual(first.digest, baseline.digest);
  await assert.rejects(
    service.registerVersion(context, { ...identity, note: 'Another update' }, 'register-1'),
    (error: unknown) => error instanceof ApplicationError && error.definition.code === 'AGENT_EVALUATION_VERSION_KEY_CONFLICT',
  );
  const second = await service.registerVersion(context, { ...identity, note: 'Another update' }, 'register-2');
  assert.equal(second.revision, '3');
  assert.deepEqual((await service.listVersions(context, identity)).versions, [second, first, baseline]);
});

test('uses separate history for each principal, project and Agent', async () => {
  const service = fixture();
  const agent = { platform: 'opencode', agentName: 'primary' };
  await service.registerVersion(context, { ...agent, note: 'Owner-only note' }, 'private-1');
  const other = { ...context, principalId: 'other' };
  const project = { ...context, projectId: 'other', workspaceId: 'other' };
  assert.deepEqual((await service.listVersions(other, agent)).versions.map(version => version.revision), ['1']);
  assert.deepEqual((await service.listVersions(project, agent)).versions.map(version => version.revision), ['1']);
  assert.deepEqual((await service.listVersions(context, { ...agent, agentName: 'another' })).versions.map(version => version.revision), ['1']);
});

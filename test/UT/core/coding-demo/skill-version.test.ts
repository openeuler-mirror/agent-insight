import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createCodingDemoService } from '../../../../packages/core/coding-demo/application/coding-demo';
import { createSkillCatalogRecords } from '../../../../packages/core/optimization/adapters/skill-catalog-records';
import { createSqliteRunner } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/session';
import { migrateSqlite } from '../../../../packages/core/foundation/storage/adapters/transactional/sqlite/maintenance';
import { readSchemaPlan } from '../../../../packages/core/foundation/storage/schema/schema-plan';
import type { DemoSessionView } from '../../../../packages/core/coding-demo/interfaces/types';

const now = '2026-12-10T00:00:00.000Z';
const context = { principalId: 'alice', projectId: 'p', workspaceId: 'p', requestId: 'skill-version-test' };
const skill = (version: number, body: string) =>
  `---\nname: patchCodingAgent\nversion: ${version}\ndescription: fixture\n---\n\n${body}\n`;
const baseline = skill(1, 'baseline body');
const optimized = skill(2, 'optimized body');

async function harness(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'coding-demo-skill-test-'));
  const database = join(directory, 'test.sqlite3');
  const plan = readSchemaPlan('packages/core/foundation/storage/schema/transactional/sqlite/upgrades');
  await migrateSqlite(database, plan);
  const runner = createSqliteRunner(database, plan);
  t.after(async () => {
    await runner.close();
    await rm(directory, { recursive: true, force: true });
  });
  const skills = createSkillCatalogRecords(runner, context.projectId);
  await skills.storeSkill(context, 'patchCodingAgent', { 'SKILL.md': skill(1, 'unrelated existing body') }, true);
  let session: DemoSessionView | undefined;
  const service = createCodingDemoService({
    records: {
      current: async () => session && structuredClone(session),
      get: async () => session && structuredClone(session),
      create: async (_context, value) => { session = structuredClone(value); return structuredClone(value); },
      change: async (_context, _id, change) => {
        session = change(structuredClone(session!));
        return structuredClone(session);
      },
    },
    devices: { listRegistered: async () => [{ id: 'device_1', name: 'device', hostname: 'device', status: 'online',
      lastSeenAt: now, platforms: [{ id: 'opencode' }], commands: [{ type: 'coding-demo.run', version: '1' }] }] },
    runs: { enqueue: async () => {}, ensure: async () => {}, result: async () => ({ state: 'received' }) },
    browser: { getTraceListStatistics: async () => ({ total: 1 }), listExecutions: async () => ({ items: [] }),
      deleteExecutions: async () => 0 },
    tags: { listTags: async () => [], createTag: async () => ({ id: 'tag' }), addExecutionTags: async () => [] },
    diagnosis: { getDebug: async () => ({ row: { status: 'running' } }), submitDebug: async () => ({ row: { status: 'running' } }),
      importReport: async () => undefined },
    skills,
    modelReady: async () => true,
    files: {},
    baselineSkill: baseline,
    optimizedSkill: optimized,
  } as Parameters<typeof createCodingDemoService>[0]);
  return { service, skills, set: (value: DemoSessionView) => { session = value; } };
}

test('stores a single baseline with the catalog version after a historical version was deleted', async t => {
  const h = await harness(t);
  const skillName = 'patchCodingAgent';
  await h.skills.createVersion(context, skillName, skill(2, 'deleted body'));
  await h.skills.deleteVersion(context, skillName, 2);
  const [one, two] = await Promise.all([h.service.createSession(context), h.service.createSession(context)]);
  assert.equal(one.session?.state.initialSkillVersion, 3);
  assert.equal(two.session?.state.initialSkillVersion, 3);
  assert.equal((await h.skills.getVersion(context, skillName, 3, false)).content, skill(3, 'baseline body'));
  assert.deepEqual((await h.skills.getSkill(context, skillName)).versions.map(row => row.version), [3, 1]);
});

test('publishes the optimized Skill under the version recorded in the session', async t => {
  const h = await harness(t);
  h.set({ id: 'demo_1', scenario: 'coding', status: 'active', clientId: 'device_1', currentStep: 'optimize',
    state: { schemaVersion: 1, currentStep: 'optimize', initialSkillVersion: 1,
      steps: { access: { status: 'done' }, model: { status: 'done' }, baseline: { status: 'done' },
        round1: { status: 'done' }, diagnose: { status: 'done' }, optimize: { status: 'awaiting_confirmation' } } },
    baseline: null, skillName: 'patchCodingAgent', createdAt: now, updatedAt: now, runs: [] });
  const view = await h.service.apply(context, 'demo_1', { type: 'confirm', step: 'optimize' });
  assert.equal(view.session?.state.optimizedSkillVersion, 2);
  assert.equal((await h.skills.getVersion(context, 'patchCodingAgent', 2, false)).content, optimized);
});

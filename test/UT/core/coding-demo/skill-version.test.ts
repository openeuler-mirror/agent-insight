import assert from 'node:assert/strict';
import test from 'node:test';
import { createCodingDemoService } from '../../../../packages/core/coding-demo/application/coding-demo';
import type { DemoSessionView } from '../../../../packages/core/coding-demo/interfaces/types';

const now = '2026-12-10T00:00:00.000Z';
const context = { principalId: 'alice', projectId: 'p', workspaceId: 'w', requestId: 'skill-version-test' };
const skill = (version: number, body: string) =>
  `---\nname: patchCodingAgent\nversion: ${version}\ndescription: fixture\n---\n\n${body}\n`;
const baseline = skill(1, 'baseline body');
const optimized = skill(2, 'optimized body');

function harness() {
  const versions = new Map<number, { content: string; changeLog?: string }>([
    [1, { content: skill(1, 'unrelated existing body') }],
  ]);
  let session: DemoSessionView | undefined;
  let created = 0;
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
    skills: {
      getSkill: async () => ({ versions: [...versions.keys()].sort((a, b) => b - a)
        .map(version => ({ version, createdAt: now, ...(versions.get(version)!.changeLog && { changeLog: versions.get(version)!.changeLog }) })) }),
      getVersion: async (_context, _name, version, includeFiles) => {
        const content = versions.get(version)!.content;
        return { name: 'patchCodingAgent', version, activeVersion: 1, content, files: ['SKILL.md'], skill: { id: 's', revision: '1', digest: 'sha256:' },
          ...(includeFiles && { fileContents: { 'SKILL.md': content } }) };
      },
      getFile: async (_context, _name, version) => ({ isText: true, content: versions.get(version)!.content, size: 1, truncated: false }),
      storeSkill: async (_context, _name, files, _activate, _origin, _key) => {
        versions.set(1, { content: files['SKILL.md'] });
        return { name: 'patchCodingAgent', version: 1, isUploaded: true };
      },
      createVersion: async (_context, _name, content, changeLog) => {
        created++;
        const version = Math.max(...versions.keys()) + 1;
        versions.set(version, { content, changeLog });
        return { name: 'patchCodingAgent', version, isUploaded: true };
      },
      activateVersion: async (_context, _name, version) => ({ name: 'patchCodingAgent', version, isUploaded: true }),
    },
    modelReady: async () => true,
    files: {},
    baselineSkill: baseline,
    optimizedSkill: optimized,
  } as Parameters<typeof createCodingDemoService>[0]);
  return { service, versions, created: () => created, set: (value: DemoSessionView) => { session = value; } };
}

test('stores and dispatches the baseline Skill with the platform-assigned version', async () => {
  const h = harness();
  const created = await h.service.createSession(context);
  assert.equal(created.session?.state.initialSkillVersion, 2);
  assert.match(h.versions.get(2)!.content, /^---\n[\s\S]*\nversion: 2\n[\s\S]*\n---\n/);
  assert.equal(h.created(), 1);
  // A second session reuses the stored baseline instead of appending another version.
  const second = await h.service.createSession(context);
  assert.equal(second.session?.state.initialSkillVersion, 2);
  assert.equal(h.created(), 1);
});

test('publishes the optimized Skill under the version recorded in the session', async () => {
  const h = harness();
  h.set({ id: 'demo_1', scenario: 'coding', status: 'active', clientId: 'device_1', currentStep: 'optimize',
    state: { schemaVersion: 1, currentStep: 'optimize', initialSkillVersion: 1,
      steps: { access: { status: 'done' }, model: { status: 'done' }, baseline: { status: 'done' },
        round1: { status: 'done' }, diagnose: { status: 'done' }, optimize: { status: 'awaiting_confirmation' } } },
    baseline: null, skillName: 'patchCodingAgent', createdAt: now, updatedAt: now, runs: [] });
  const view = await h.service.apply(context, 'demo_1', { type: 'confirm', step: 'optimize' });
  assert.equal(view.session?.state.optimizedSkillVersion, 2);
  assert.match(h.versions.get(2)!.content, /^---\n[\s\S]*\nversion: 2\n[\s\S]*\n---\n/);
});

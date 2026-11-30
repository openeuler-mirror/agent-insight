import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLangfuseTraceIntake, createOpenCodeSkillSync } from '../../../../packages/core/observation/adapters/collector-integration-mock';

const context = { projectId: 'fixture-project', workspaceId: 'fixture-project', principalId: 'fixture', requestId: 'fixture-request' };

test('Langfuse intake accepts only its configured project key and delegates to real Trace ingestion', async () => {
  let owner = '';
  const service = createLangfuseTraceIntake({
    projectId: context.projectId, publicKey: 'fixture-collector', secretKey: 'synthetic-collector-key-1234567',
  }, { async acceptOtlp(authenticatedContext) {
    owner = authenticatedContext.principalId;
    return { receiptId: 'receipt', state: 'accepted', sha256: 'fixture' };
  } });
  assert.throws(() => service.authenticate({ ...context, publicKey: 'fixture-collector', secretKey: 'bad' }));
  assert.throws(() => service.authenticate({ ...context, projectId: 'other', publicKey: 'fixture-collector', secretKey: 'synthetic-collector-key-1234567' }));
  const authorized = service.authenticate({ ...context, publicKey: 'fixture-collector', secretKey: 'synthetic-collector-key-1234567' });
  const payload = Buffer.from(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{
    traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'fixture trace',
    startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000000100000000',
  }] }] }] }));
  const accepted = await service.ingest(authorized, payload);
  assert.equal(owner, 'langfuse:fixture-collector');
  assert.deepEqual(accepted, { status: 'accepted', received: 1, sessions: ['a'.repeat(32)] });
});

test('OpenCode workspace fixture syncs pinned bytes from the caller Skill catalog', async () => {
  const date = '2026-01-04T00:00:00.000Z';
  const service = createOpenCodeSkillSync({
    async listSkills() {
      return { items: [{ name: 'search-fixture', description: '', category: 'mock', activeVersion: 2, canManage: true,
        isUploaded: true, versions: [{ version: 2, createdAt: date }] }], total: 1, page: 1, pageSize: 100, pages: 1 };
    },
    async downloadVersion(who, name, version) {
      assert.equal(who.principalId, context.principalId);
      assert.equal(name, 'search-fixture');
      assert.equal(version, 2);
      return Buffer.from('fixture archive');
    },
  });
  const manifest = await service.listManifest(context);
  assert.equal(manifest.skills[0].version, '2');
  assert.match(manifest.skills[0].downloadUrl, /\/skills\/search-fixture\/versions\/2\/download$/);
  assert.deepEqual(await service.syncVersion(context, { skillId: 'search-fixture', version: '2' }),
    await service.syncVersion(context, { skillId: 'search-fixture', version: '2' }));
  await assert.rejects(service.syncVersion(context, { skillId: 'search-fixture', version: '../private' }));
});

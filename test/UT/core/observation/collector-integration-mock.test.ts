import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { observationError } from '../../../../packages/core/observation/validation/observation-errors';
import { createLangfuseTraceIntake, createOpenCodeSkillSync } from '../../../../packages/core/observation/adapters/collector-integration-mock';

const context = { projectId: 'fixture-project', workspaceId: 'fixture-project', principalId: 'fixture', requestId: 'fixture-request' };

test('Langfuse intake accepts only its configured project key and delegates to real Trace ingestion', async () => {
  let owner = '';
  let submitted;
  const session = 'a'.repeat(32);
  const service = createLangfuseTraceIntake({
    projectId: context.projectId, publicKey: 'fixture-collector', secretKey: 'synthetic-collector-key-1234567',
  }, { async acceptOtlpExport(authenticatedContext, content, key, wire) {
    owner = authenticatedContext.principalId;
    submitted = { content, key, wire };
    return { receipt: { receiptId: 'receipt', state: 'accepted', sha256: 'fixture' }, spanCount: 1, traceIds: [session] };
  } });
  assert.throws(() => service.authenticate({ ...context, publicKey: 'fixture-collector', secretKey: 'bad' }));
  assert.throws(() => service.authenticate({ ...context, projectId: 'other', publicKey: 'fixture-collector', secretKey: 'synthetic-collector-key-1234567' }));
  const authorized = await service.authenticate({ ...context, publicKey: 'fixture-collector', secretKey: 'synthetic-collector-key-1234567' });
  const payload = Buffer.from([42, 19, 187]);
  const wire = { media: 'protobuf', compression: 'gzip', maxBytes: 1024 } as const;
  const accepted = await service.ingest(authorized, payload, wire);
  assert.equal(owner, 'langfuse:fixture-collector');
  assert.deepEqual(submitted, { content: payload, key: 'langfuse:' + createHash('sha256').update(payload).digest('hex'), wire });
  assert.deepEqual(accepted, { status: 'accepted', received: 1, sessions: [session] });
});

test('Langfuse uses the verified personal Key only with its own account name', async () => {
  const service = createLangfuseTraceIntake({
    projectId: 'default',
    personal: async key => key === 'synthetic-personal-key' ? { username: 'fixture', principalId: 'account:fixture' } : undefined,
  }, { async acceptOtlpExport() { return undefined; } });
  const input = { projectId: 'default', requestId: 'fixture', publicKey: 'fixture', secretKey: 'synthetic-personal-key' };
  assert.equal((await service.authenticate(input)).principalId, 'account:fixture');
  await assert.rejects(async () => service.authenticate({ ...input, publicKey: 'other-account' }));
  await assert.rejects(async () => service.authenticate({ ...input, projectId: 'other' }));
});

test('Langfuse keeps protocol errors and storage failures distinct', async () => {
  const failureCases = [
    ['TRACE_INVALID_OTLP', 'invalid-input', 'LANGFUSE_TRACE_INVALID'],
    ['TRACE_PAYLOAD_TOO_LARGE', 'payload-too-large', 'LANGFUSE_TRACE_TOO_LARGE'],
    ['TRACE_ARTIFACT_UNAVAILABLE', 'unavailable', 'TRACE_ARTIFACT_UNAVAILABLE'],
  ] as const;
  for (const [code, category, expected] of failureCases) {
    const app = createLangfuseTraceIntake({ projectId: 'project', publicKey: 'public', secretKey: 'secret' }, {
      async acceptOtlpExport() { throw observationError(code, category, 'fixture'); },
    });
    await assert.rejects(app.ingest(context, Buffer.from('{}')),
      (error: { definition?: { code?: string } }) => error.definition?.code === expected);
  }
  const app = createLangfuseTraceIntake({ projectId: 'project', publicKey: 'public', secretKey: 'secret' }, {
    async acceptOtlpExport() { return undefined; },
  });
  assert.deepEqual(await app.ingest(context, Buffer.from('{}')), { status: 'accepted', received: 0, sessions: [] });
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

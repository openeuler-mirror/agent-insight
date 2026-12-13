import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { observationError } from '../../../../packages/core/observation/validation/observation-errors';
import { createLangfuseTraceIntake, createOpenCodeSkillSync } from '../../../../packages/core/observation/adapters/collector-integration-mock';
import { createCollectorReplay } from '../../../support/observation-collector';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';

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

for (const integration of ['langchain', 'langgraph']) {
  test('Langfuse-compatible ' + integration + ' report preserves parented generation and tool spans', async () => {
    const traceId = 'f'.repeat(32);
    const rootId = '1'.repeat(16);
    const modelId = '2'.repeat(16);
    const toolId = '3'.repeat(16);
    const attributes = (values: Record<string, string>) =>
      Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));
    const received: ReturnType<typeof parseOtlp>[] = [];
    const service = createLangfuseTraceIntake({
      projectId: context.projectId, publicKey: 'fixture-team', secretKey: 'fixture-langfuse-secret',
    }, {
      async acceptOtlpExport(who, content) {
        assert.equal(who.principalId, 'langfuse:fixture-team');
        const spans = parseOtlp(JSON.parse(Buffer.from(content).toString('utf8')));
        received.push(spans);
        return { receipt: { receiptId: 'receipt', state: 'accepted', sha256: 'fixture' },
          spanCount: spans.length, traceIds: [...new Set(spans.map(item => item.traceId))] };
      },
    });
    const identity = await service.authenticate({ ...context, publicKey: 'fixture-team', secretKey: 'fixture-langfuse-secret' });
    const timed = { traceId, startTimeUnixNano: '1794441600000000000', endTimeUnixNano: '1794441600150000000' };
    const output = '{"status":"shipped"}';
    const body = Buffer.from(JSON.stringify({ resourceSpans: [{
      resource: { attributes: attributes({ 'service.name': integration }) },
      scopeSpans: [{ scope: { name: 'langfuse-sdk' }, spans: [
        { ...timed, spanId: rootId, name: integration + ' workflow', attributes: attributes({
          'langfuse.observation.type': 'chain', 'langfuse.observation.input': '{"query":"check order"}',
        }) },
        { ...timed, spanId: modelId, parentSpanId: rootId, name: 'Chat model', attributes: attributes({
          'langfuse.observation.type': 'generation', 'langfuse.observation.model.name': 'fixture-model',
        }) },
        { ...timed, spanId: toolId, parentSpanId: rootId, name: 'lookup_order', attributes: attributes({
          'langfuse.observation.type': 'tool', 'langfuse.observation.output': output,
        }) },
      ] }],
    }] }));
    assert.deepEqual(await service.ingest(identity, body), { status: 'accepted', received: 3, sessions: [traceId] });
    const [[root, model, tool]] = received;
    assert.equal(root.attributes['service.name'], integration);
    assert.equal(root.attributes['langfuse.observation.type'], 'chain');
    assert.equal(model.parentSpanId, root.spanId);
    assert.equal(model.attributes['langfuse.observation.model.name'], 'fixture-model');
    assert.equal(tool.parentSpanId, root.spanId);
    assert.equal(tool.attributes['langfuse.observation.output'], output);

    const replay = createCollectorReplay();
    for (const [index, id] of [[0, traceId], [1, 'a'.repeat(32)], [0, traceId]] as const) {
      const run = JSON.parse(body.toString());
      const group = run.resourceSpans[0].scopeSpans[0];
      group.scope = { name: integration };
      for (const span of group.spans) {
        span.traceId = id;
        span.attributes = attributes(span.spanId === rootId ? { 'gen_ai.conversation.id': 'order-thread', input: 'query ' + index }
          : span.spanId === modelId ? { 'gen_ai.operation.name': 'chat', 'gen_ai.request.model': 'fixture-model' }
          : { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'lookup_order' });
      }
      await replay.ingest('traces', run);
    }
    const runs = await replay.read();
    assert.equal(runs.length, 2);
    for (const { detail, executions: [row] } of runs) {
      assert.equal(row.llmCalls, 1);
      assert.equal(row.toolCallCount, 1);
      assert.equal(detail.spans.length, 3);
      assert.equal(row.input, detail.traceId === traceId ? 'query 0' : 'query 1');
    }
  });
}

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

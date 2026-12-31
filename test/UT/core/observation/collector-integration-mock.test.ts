import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { observationError } from '../../../../packages/core/observation/validation/observation-errors';
import { createLangfuseTraceIntake, createOpenCodeSkillSync } from '../../../../packages/core/observation/adapters/collector-integration-mock';
import { createCollectorReplay } from '../../../support/observation-collector';
import { parseOtlp } from '../../../../packages/core/observation/application/trace-input';
import { hasLangfuseRootUser, normalizeLangfuseSpan, projectLangfuseTrace } from '../../../../packages/core/observation/adapters/langfuse-otlp';
import { createIndexedExecutionArchive } from '../../../../packages/core/observation/application/indexed-execution-archive';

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
          'langfuse.observation.input': JSON.stringify({ messages: [{ type: 'human', content: 'check order' }] }),
          'langfuse.observation.output': JSON.stringify({ type: 'ai', content: 'dispatch confirmed' }),
          'langfuse.observation.usage_details': '{"input":10,"input_cache_read":5,"output":3,"total":18}',
          'langfuse.observation.model.parameters': '{"temperature":0.2}',
        }) },
        { ...timed, spanId: toolId, parentSpanId: rootId, name: 'lookup_order', attributes: attributes({
          'langfuse.observation.type': 'tool', 'langfuse.observation.output': output,
          'langfuse.observation.input': '{"order":"1"}', 'langfuse.observation.metadata.tool_call_id': 'call-1',
        }) },
      ] }],
    }] }));
    assert.deepEqual(await service.ingest(identity, body), { status: 'accepted', received: 3, sessions: [traceId] });
    const [[root, model, tool]] = received;
    assert.equal(root.attributes['service.name'], integration);
    assert.equal(root.attributes['langfuse.observation.type'], 'chain');
    assert.equal(root.attributes['gen_ai.operation.name'], 'invoke_agent');
    assert.equal(model.parentSpanId, root.spanId);
    assert.equal(model.attributes['langfuse.observation.model.name'], 'fixture-model');
    assert.equal(model.attributes['gen_ai.operation.name'], 'chat');
    assert.equal(model.attributes['gen_ai.request.model'], 'fixture-model');
    assert.deepEqual(model.attributes['gen_ai.input.messages'], [{ type: 'human', role: 'user', content: 'check order' }]);
    assert.deepEqual(model.attributes['gen_ai.output.messages'], { type: 'ai', role: 'assistant', content: 'dispatch confirmed' });
    assert.equal(model.attributes['gen_ai.usage.input_tokens'], 15);
    assert.equal(model.attributes['gen_ai.usage.output_tokens'], 3);
    assert.equal(model.attributes['gen_ai.usage.total_tokens'], 18);
    assert.equal(model.attributes['gen_ai.usage.cache_read.input_tokens'], 5);
    assert.equal(model.attributes['gen_ai.request.temperature'], 0.2);
    assert.equal(tool.parentSpanId, root.spanId);
    assert.equal(tool.attributes['langfuse.observation.output'], output);
    assert.equal(tool.attributes['gen_ai.operation.name'], 'execute_tool');
    assert.equal(tool.attributes['gen_ai.tool.call.id'], 'call-1');
    assert.deepEqual(tool.attributes['gen_ai.tool.call.arguments'], { order: '1' });
    assert.deepEqual(tool.attributes['gen_ai.tool.call.result'], { status: 'shipped' });
    for (const span of [root, model, tool]) {
      const legacy = { ...span, attributes: Object.fromEntries(Object.entries(span.attributes).filter(([key]) => key.startsWith('langfuse.') || key === 'service.name')) };
      const restored = normalizeLangfuseSpan(legacy);
      assert.equal(restored.parentSpanId, span.parentSpanId);
      assert.deepEqual(normalizeLangfuseSpan(restored), restored);
      for (const [key, value] of Object.entries(restored.attributes)) assert.deepEqual(value, span.attributes[key]);
    }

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

test('Langfuse child Agent reliability evidence works even without a historical execution summary', async () => {
  const replay = createCollectorReplay();
  const traceId = 'a'.repeat(32), rootId = '1'.repeat(16), childId = '2'.repeat(16);
  const timed = { traceId, startTimeUnixNano: '1794441600000000000', endTimeUnixNano: '1794441600150000000' };
  await replay.ingest('traces', { resourceSpans: [{ scopeSpans: [{ spans: [
    { ...timed, spanId: rootId, name: 'supervisor', attributes: [{ key: 'langfuse.observation.type', value: { stringValue: 'agent' } }] },
    { ...timed, spanId: childId, parentSpanId: rootId, name: 'worker', attributes: [{ key: 'langfuse.observation.type', value: { stringValue: 'agent' } }] },
  ] }] }] });
  await replay.read();
  const archive = createIndexedExecutionArchive({
    async getTraceDetail() { throw new Error('Historical child lookup must use the focused page'); },
    getTraceSpanPage(_context, id, query) { return replay.readSpanPage(id, query.limit, query.focus); },
  }, { async listExecutions() { return { items: [] }; } });
  const evidence = await archive.reliability(replay.context, `${traceId}:${childId}`);
  assert.equal(evidence.executionId, `${traceId}:${childId}`);
  assert.equal(evidence.anomalyCount, 0);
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

test('Langfuse historical root projection extracts nested user history and final child generation without changing source spans', () => {
  const request = JSON.stringify({ request: { history: [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'past' },
    { role: 'user', content: 'current' }] } });
  const traceId = 'a'.repeat(32);
  const root = normalizeLangfuseSpan({ traceId, spanId: '1'.repeat(16), name: 'chat', startTimeUnixNano: '1',
    attributes: { 'langfuse.observation.type': 'chain', 'langfuse.observation.input': request, 'langfuse.observation.output': request } });
  const generation = normalizeLangfuseSpan({ traceId, spanId: '2'.repeat(16), parentSpanId: root.spanId, name: 'model', startTimeUnixNano: '2',
    attributes: { 'langfuse.observation.type': 'generation', 'langfuse.observation.output': '{"type":"ai","content":"final answer"}' } });
  const chain = normalizeLangfuseSpan({ traceId, spanId: '3'.repeat(16), parentSpanId: root.spanId, name: 'chain', startTimeUnixNano: '3',
    attributes: { 'langfuse.observation.type': 'chain' } });
  const projected = projectLangfuseTrace([root, generation, chain]);
  assert.equal(projected[0].attributes.query, 'current');
  assert.equal(projected[0].attributes.finalResult, 'final answer');
  assert.equal(projected[0].attributes['langfuse.observation.output'], request);
  assert.equal(root.attributes.finalResult, undefined);
  assert.equal(projected[2].attributes.kind, 'chain');
  assert.equal(projectLangfuseTrace([root], { input: 'current', output: 'final answer' })[0].attributes.finalResult, 'final answer');
});

test('Langfuse root questions and answers precede model calls and never come from a delegated Agent', () => {
  const span = (spanId: string, parentSpanId: string | undefined, type: string, input?: unknown, output?: unknown) =>
    normalizeLangfuseSpan({ traceId: 'a'.repeat(32), spanId, parentSpanId, name: type, startTimeUnixNano: '1',
      attributes: { 'langfuse.observation.type': type,
        ...(input !== undefined && { 'langfuse.observation.input': JSON.stringify(input) }),
        ...(output !== undefined && { 'langfuse.observation.output': JSON.stringify(output) }) } });
  const user = (content: unknown) => ({ role: 'user', content });
  const assistant = (content: string) => ({ role: 'assistant', content });
  const history = [user('old question'), assistant('old answer')];
  const messages = [user('current question')];
  const chain = span('chain', 'root', 'chain');
  const model = span('model', 'chain', 'generation', { messages: [user('internal prompt')] }, assistant('intermediate'));
  const child = span('child', 'root', 'agent');
  const delegated = span('submodel', 'child', 'generation', { messages: [user('child prompt')] }, assistant('child answer'));
  for (const input of ['current question', { query: 'current question' }, { request: { history, messages } },
    { request: { messages } }, { messages: [...history, user([{ type: 'text', text: 'current question' }])] }]) {
    const root = span('root', undefined, 'agent', input, typeof input === 'string' ? 'final' : { final_output: 'final' });
    const [result] = projectLangfuseTrace([root, chain, model, child, delegated]);
    assert.equal(result.attributes.query, 'current question');
    assert.equal(result.attributes.finalResult, 'final');
    assert.equal(result.attributes['langfuse.observation.input'], JSON.stringify(input));
  }
  const current = [...history, ...messages];
  for (const key of ['langfuse.observation.metadata.input', 'langfuse.trace.metadata.input']) {
    for (const [input, expected] of [
      [{ messages: history }, 'metadata question'],
      [{ messages: current }, 'current question'],
      [{ messages: [...history, user([{ type: 'image_url', url: 'image' }])] }, undefined],
      [{ request: { history } }, 'metadata question'],
      [{ request: { history, messages } }, 'current question'],
      [{ request: { history, messages: [user([{ type: 'image_url', url: 'image' }])] } }, undefined],
    ] as const) {
      const raw = { 'langfuse.observation.type': 'agent', 'langfuse.observation.input': JSON.stringify(input), [key]: 'metadata question' };
      const root = normalizeLangfuseSpan({ ...span('root', undefined, 'agent'), attributes: raw });
      assert.equal(projectLangfuseTrace([root, chain, model])[0].attributes.query, expected);
    }
  }
  const unanswered = span('root', undefined, 'agent', { query: 'current question' }, { messages: current });
  assert.equal(projectLangfuseTrace([unanswered, child, delegated])[0].attributes.finalResult, undefined);
  assert.equal(projectLangfuseTrace([unanswered, chain, model])[0].attributes.finalResult, 'intermediate');
  const answered = span('root', undefined, 'agent', { query: 'current question' }, { messages: [...current, assistant('current answer')] });
  assert.equal(projectLangfuseTrace([answered, chain, model])[0].attributes.finalResult, 'current answer');
  const missing = span('root', undefined, 'agent');
  const [fallback] = projectLangfuseTrace([missing, chain, model, child, delegated]);
  assert.equal(fallback.attributes.query, 'internal prompt');
  assert.equal(fallback.attributes.finalResult, 'intermediate');
  const [isolated] = projectLangfuseTrace([missing, child, delegated]);
  assert.equal(isolated.attributes.query, undefined);
  assert.equal(isolated.attributes.finalResult, undefined);
  const image = span('root', undefined, 'agent', { messages: [...history, user([{ type: 'image_url', url: 'image' }])] });
  assert.equal(projectLangfuseTrace([image, chain, model])[0].attributes.query, undefined);
});

test('Langfuse ignores completed turns, failed attempts and empty replies within the owning Agent', () => {
  const user = (content: unknown) => ({ role: 'user', content });
  const assistant = (content: string) => ({ role: 'assistant', content });
  const history = [user('previous'), assistant('previous answer')];
  const messages = [...history, user('current')];
  function make(spanId: string, type: string, input?: unknown, output?: unknown, extra: Record<string, string> = {}) {
    return normalizeLangfuseSpan({ traceId: 'a'.repeat(32), spanId, parentSpanId: spanId === 'root' ? undefined : 'root',
      name: type, startTimeUnixNano: spanId === 'retry' ? '2' : '1', attributes: { 'langfuse.observation.type': type,
        ...(input !== undefined && { 'langfuse.observation.input': JSON.stringify(input) }),
        ...(output !== undefined && { 'langfuse.observation.output': JSON.stringify(output) }), ...extra } });
  }
  const failed = make('failed', 'generation', undefined, undefined, { 'langfuse.observation.level': 'ERROR' });
  const retry = make('retry', 'generation', { messages }, assistant('model answer'));
  const project = (root: typeof retry) => projectLangfuseTrace([root, failed, retry])[0].attributes;
  for (const operation of ['invoke_agent', 'create_agent', 'execute_agent']) {
    const root = make('root', 'agent', { request: { history } }, undefined, { 'gen_ai.operation.name': operation });
    assert.equal(root.attributes.query, undefined);
    assert.equal(root.attributes['gen_ai.operation.name'], operation);
    assert.equal(project(root).query, 'current');
    assert.equal(project(root).finalResult, 'model answer');
  }
  assert.equal(project(make('root', 'chain', { request: { history: [...history, user('pending')] } })).query, 'pending');
  const image = make('root', 'agent', { request: { history: [...history, user([{ type: 'image_url' }])] } });
  assert.equal(project(image).query, undefined);
  const blank = { ...assistant('  '), tool_calls: [{ id: 'search' }] };
  assert.equal(project(make('root', 'agent', 'current', { messages: [...messages, blank] })).finalResult, 'model answer');
  assert.equal(project(make('root', 'agent', 'current', { messages: [...messages, assistant('final'), blank] })).finalResult, 'final');
  for (const key of ['langfuse.observation.metadata.input', 'langfuse.trace.metadata.input']) {
    const model = make('model', 'generation', 'internal model prompt', assistant('final'), { [key]: 'metadata question' });
    assert.equal(projectLangfuseTrace([make('root', 'agent'), model])[0].attributes.query, 'metadata question');
    assert.equal(projectLangfuseTrace([make('root', 'agent', 'explicit'), model])[0].attributes.query, 'explicit');
  }
  const shared = { 'langfuse.trace.metadata.input': 'parent question' };
  assert.equal(make('child', 'agent', undefined, undefined, shared).attributes.query, undefined);
  assert.equal(make('child', 'agent', undefined, undefined, { ...shared, 'langfuse.observation.metadata.input': 'local' }).attributes.query, 'local');
});

test('Langfuse accepts a roleless Generation message but excludes non-assistant speakers', () => {
  const base = { traceId: 'a'.repeat(32), name: 'main', startTimeUnixNano: '1' };
  const root = normalizeLangfuseSpan({ ...base, spanId: 'root', attributes: { 'langfuse.observation.type': 'agent' } });
  const answer = (fields: Record<string, string>) => {
    const model = normalizeLangfuseSpan({ ...base, spanId: 'model', parentSpanId: 'root', attributes: {
      'langfuse.observation.type': 'generation', 'langfuse.observation.output': JSON.stringify({ ...fields, content: 'final' }),
    } });
    return projectLangfuseTrace([root, model])[0].attributes.finalResult;
  };
  assert.equal(answer({}), 'final');
  assert.equal(answer({ type: 'message' }), 'final');
  assert.equal(answer({ role: 'assistant', type: 'message' }), 'final');
  for (const role of ['user', 'human', 'tool', 'system']) {
    assert.equal(answer({ type: 'message', role }), undefined);
    assert.equal(answer({ type: role }), undefined);
  }
});

test('Langfuse user deduplication follows wrappers but stops at a delegated Agent', () => {
  const user = { spanId: 'user', parentSpanId: 'bridge', attributes: { trace_kind: 'user' } };
  const bridge = { spanId: 'bridge', parentSpanId: 'root', attributes: { kind: 'chain' } };
  assert.equal(hasLangfuseRootUser([user, bridge], 'root'), true);
  assert.equal(hasLangfuseRootUser([user], 'root'), false);
  for (const attributes of [{ kind: 'agent' }, { 'gen_ai.operation.name': 'execute_agent' },
    { 'langfuse.observation.type': 'agent' }, { executionId: 'child' }]) {
    const child = { spanId: 'child', parentSpanId: 'root', attributes };
    const spans = [child, { ...bridge, parentSpanId: 'child' }, user];
    assert.equal(hasLangfuseRootUser(spans, 'root'), false);
    assert.equal(hasLangfuseRootUser(spans, 'child'), true);
    assert.equal(hasLangfuseRootUser([...spans, { ...user, spanId: 'another', parentSpanId: 'root' }], 'root'), true);
  }
});

test('Langfuse computes missing totals from the retained OTLP and Langfuse counts, including zeros', () => {
  function usage(standard: Record<string, number>, details: Record<string, number>) {
    const span = normalizeLangfuseSpan({ traceId: 'a'.repeat(32), spanId: '1'.repeat(16), name: 'model', startTimeUnixNano: '1',
      attributes: { 'langfuse.observation.type': 'generation', 'langfuse.observation.usage_details': JSON.stringify(details),
        ...Object.fromEntries(Object.entries(standard).map(([k, v]) => ['gen_ai.usage.' + k + '_tokens', v])) } });
    assert.deepEqual(normalizeLangfuseSpan(span), span);
    return ['input', 'output', 'total'].map(key => span.attributes['gen_ai.usage.' + key + '_tokens']);
  }
  assert.deepEqual(usage({}, { input_cache_read: 10, output: 2 }), [10, 2, 12]);
  assert.deepEqual(usage({}, { input_cache_creation: 6, input_cache_read: 4, output: 2, total: 12 }), [10, 2, 12]);
  assert.deepEqual(usage({}, { input: 10, output_reasoning: 2 }), [10, 2, 12]);
  assert.deepEqual(usage({ input: 10 }, { output_reasoning: 2, total: 12 }), [10, 2, 12]);
  assert.deepEqual(usage({}, { input_tokens: 10, input_cache_read: 8, output_tokens: 2, reasoning: 1 }), [10, 2, 12]);
  assert.deepEqual(usage({}, {}), [undefined, undefined, undefined]);
  assert.deepEqual(usage({ input: 10 }, { output: 2 }), [10, 2, 12]);
  assert.deepEqual(usage({ output: 2 }, { input: 10 }), [10, 2, 12]);
  assert.deepEqual(usage({ input: 0 }, { input: 8, output: 0 }), [0, 0, 0]);
  assert.deepEqual(usage({}, { input: 10, output: 2, total: 12, input_cache_read: 4, reasoning: 1 }), [10, 2, 12]);
  assert.deepEqual(usage({ total: 12 }, { input: 10, output: 2, input_cache_read: 4 }), [10, 2, 12]);
  assert.deepEqual(usage({ total: 20 }, { input: 10, output: 2, total: 12 }), [10, 2, 20]);
});

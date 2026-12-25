import { encodeTeamHistory } from '../../../../extensions/observation/agent-runtimes/jiuwen/team-history';
import { createEvaluationHandler } from '../../../../apps/client/src/handlers/evaluation-execution';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createDeviceEvaluation, matchesJiuwenExecution } from '../../../../packages/core/evaluation/adapters/device-execution';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { Delivery } from '../../../../packages/core/foundation/device-commands/device-command-service';
import { deviceEvaluationKind, jiuwenNoExecutionNodeCode, type DeviceSkillExecution, type TeamExecution, type NativeEvaluationAgent, type NativeEvaluationTrace } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';

const context = { projectId: 'default', workspaceId: 'default', principalId: 'evaluation-worker', requestId: 'request' };
const deviceId = 'device-1';
const device = { ...context, principalId: 'device:' + deviceId };
const selection = { clientId: deviceId, platform: 'opencode', agent: 'opencode', model: 'local/main' };
const input = { runId: 'run-1', caseId: 'case-1', prompt: 'Inspect the source', timeoutMs: 1000, deviceSelection: selection };
const messageId = createHash('sha256').update(JSON.stringify([context.projectId, input.runId, input.caseId])).digest('hex');
const traceId = messageId.slice(0, 32);
const rootId = messageId.slice(32, 48);
const attempt = 2;
const childId = 'a'.repeat(16);
const toolId = 'b'.repeat(16);
const receipt = { receiptId: 'trace-receipt', state: 'indexed' as const, sha256: 'recorded-sha256' };

const attributes = (fields: Record<string, string>) => Object.entries(fields).map(([key, stringValue]) => ({ key, value: { stringValue } }));
const root = {
  traceId, spanId: rootId, name: 'OpenCode: case execution', startTimeUnixNano: '100', endTimeUnixNano: '500',
  attributes: attributes({
    'evaluation.run_id': input.runId, 'evaluation.case_id': input.caseId, 'device.id': deviceId,
    'gen_ai.request.model': selection.model, output: 'agent final answer',
  }),
};
const child = { ...root, spanId: childId, parentSpanId: rootId, name: 'invoke_agent explore', attributes: attributes({ output: 'child answer' }) };
const tool = { ...child, spanId: toolId, parentSpanId: childId, name: 'tool read' };
const scope = (...spans: unknown[]) => ({ scopeSpans: [{ spans }] });

function fixture(runtime?: NativeEvaluationAgent, targetAvailable = true, skillExecution?: DeviceSkillExecution, collaboration?: TeamExecution) {
  const commandVersion = collaboration ? '5' : skillExecution ? '3' : runtime ? '2' : '1';
  const stored = new Map<string, Buffer>();
  const archived: unknown[] = [];
  let delivery: Delivery = { messageId, state: 'received' };
  let raw: Uint8Array | undefined;
  const create = async (body: AsyncIterable<Uint8Array>) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const id = createHash('sha256').update(bytes).digest('hex');
    stored.set(id, bytes);
    return { id, projectId: context.projectId, revision: '1', digest: 'sha256:' + id, sizeBytes: bytes.length };
  };
  const commandInput = { runId: input.runId, caseId: input.caseId, prompt: input.prompt, timeoutMs: input.timeoutMs,
    traceId, spanId: rootId, model: selection.model, ...(runtime && { runtime }), ...(collaboration && { collaboration }), ...(skillExecution && { skillExecution }) };
  const subject = createDeviceEvaluation({
    artifacts: {
      put: (_, body) => create(body),
      async read(_, artifact) {
        const bytes = stored.get(artifact.id);
        assert.ok(bytes);
        return (async function* () { yield bytes; })();
      },
      async remove() { assert.fail('Unexpected removal'); },
    },
    commands: {
      async enqueue(_, target, command) {
        assert.equal(target, deviceId);
        assert.equal(command.messageId, messageId);
        assert.equal(command.version, commandVersion);
        assert.deepEqual(JSON.parse(stored.get(command.payload.id)!.toString()), commandInput);
        return { id: messageId };
      },
      async getReceipt() { return delivery; },
      async claimNext() { return null; },
      async getCommand(_, target, commandId) {
        assert.equal(target, deviceId);
        assert.equal(commandId, messageId);
        const payload = await create((async function* () { yield Buffer.from(JSON.stringify(commandInput)); })());
        return { messageId, attempt, correlationId: input.runId, type: deviceEvaluationKind, version: commandVersion, payload };
      },
      async acknowledge() { return { messageId, state: 'received' }; },
      async complete(_, target, commandId, result) {
        assert.equal(target, deviceId);
        assert.equal(commandId, messageId);
        assert.equal(result.attempt, attempt);
        assert.equal(result.outcome, 'processed');
        delivery = { messageId, state: 'processed', result: result.result };
        return delivery;
      },
    },
    observation: {
      async acceptOtlp(owner, bytes, key) {
        assert.equal(owner.principalId, 'experiment-owner');
        assert.equal(key, 'device-execution:' + messageId);
        raw = bytes;
        archived.push(JSON.parse(Buffer.from(bytes).toString('utf8')));
        return receipt;
      },
      async getReceipt(owner, id) {
        assert.equal(owner.principalId, 'experiment-owner');
        assert.equal(id, receipt.receiptId);
        return receipt;
      },
      async getRaw(owner, id) {
        assert.equal(owner.principalId, 'experiment-owner');
        assert.equal(id, receipt.receiptId);
        assert.ok(raw);
        return raw;
      },
    },
    async validateTarget(_, runId, picked, needsSkillSnapshot, _conversation, selectedTeam) {
      assert.deepEqual(selectedTeam, collaboration);
      assert.equal(needsSkillSnapshot, Boolean(skillExecution));
      assert.equal(runId, input.runId);
      assert.deepEqual(picked, { ...selection, ...runtime });
      return targetAvailable;
    },
    traceOwner: async (_, runId) => {
      assert.equal(runId, input.runId);
      return 'experiment-owner';
    },
    async resolveNativeTrace(owner, reference, enterprise, team) {
      assert.equal(team, !!collaboration);
      assert.equal(owner.principalId, 'experiment-owner');
      assert.equal(enterprise, true);
      assert.equal(reference.sessionId, 'web_session');
      assert.equal(reference.requestId, 'request-identifier');
      return { traceId: 'c'.repeat(32), text: reference.text };
    },
  });

  return {
    complete: (trace: unknown, deliveryAttempt = attempt) => subject.gateway.complete(device, deviceId, {
      messageId, attempt: deliveryAttempt, outcome: 'processed', trace,
    }),
    completeNative: (nativeTrace: NativeEvaluationTrace) => subject.gateway.complete(device, deviceId, {
      messageId, attempt, outcome: 'processed', nativeTrace,
    }),
    fail: (code: string) => {
      delivery = { messageId, state: 'failed', error: { code, message: 'internal device message', error_id: 'device-error',
        request_id: 'device-request', retryable: false } };
    },
    execute: () => subject.executor.executeCase(context, {
      ...input, deviceSelection: { ...selection, ...runtime }, skillExecution, collaboration,
    }),
    archived,
  };
}

test('archives one complete device Trace across resources and scopes and returns the recorded root output for scoring', async () => {
  const subject = fixture();
  const trace = { resourceSpans: [scope(tool), { scopeSpans: [{ spans: [child] }, { spans: [root] }] }] };

  assert.equal((await subject.complete(trace)).state, 'processed');
  assert.deepEqual(subject.archived, [trace]);

  const executed = await subject.execute();
  assert.equal(executed.text, 'agent final answer');
  assert.equal(executed.traceId, traceId);
});

test('keeps old single-span device results readable', async () => {
  const subject = fixture();
  await subject.complete({ resourceSpans: [scope(root)] });
  assert.equal((await subject.execute()).text, 'agent final answer');
});

test('dispatches a v2 Jiuwen enterprise run and scores the answer only when its own Trace resolves', async () => {
  const subject = fixture({ platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) });
  const nativeTrace = { sessionId: 'web_session', text: 'real agent answer' };
  const ref = { sessionId: nativeTrace.sessionId, requestId: 'request-identifier' };
  const invocation = { traceId, spanId: childId, parentSpanId: rootId, name: 'native', startTimeUnixNano: '100',
    endTimeUnixNano: '500', attributes: { 'openjiuwen.execution.subject.kind': 'main_agent',
      'openjiuwen.request.id': ref.requestId, 'gen_ai.conversation.id': ref.sessionId,
      'openjiuwen.trajectory.record.kind': 'turn', 'agent_insight.session_turn': true,
      'openjiuwen.trace.root': false, 'openjiuwen.trace.complete': true } };
  assert.ok(matchesJiuwenExecution(invocation, ref, true));
  const leader = { ...invocation, attributes: { ...invocation.attributes, 'openjiuwen.execution.subject.kind': 'team_leader' } };
  assert.equal(matchesJiuwenExecution(leader, ref, true), false);
  assert.equal(matchesJiuwenExecution(invocation, ref, true, undefined, true), false);
  assert.equal(matchesJiuwenExecution(leader, ref, true, undefined, true), true);
  assert.equal(matchesJiuwenExecution(leader, { ...ref, requestId: 'unrelated' }, true, undefined, true), false);
  assert.equal(matchesJiuwenExecution({ ...leader, attributes: { ...leader.attributes,
    'openjiuwen.execution.subject.kind': 'team_member' } }, ref, true, undefined, true), false);
  assert.equal(matchesJiuwenExecution(invocation, { ...ref, requestId: 'different' }, true), false);
  for (const change of [{ 'gen_ai.conversation.id': 'other' }, { 'openjiuwen.execution.subject.kind': 'subagent' },
    { 'openjiuwen.trace.complete': false }, { 'openjiuwen.trajectory.record.kind': 'agent' }]) {
    assert.equal(matchesJiuwenExecution({ ...invocation, attributes: { ...invocation.attributes, ...change } }, ref, true), false);
  }
  await assert.rejects(subject.completeNative(nativeTrace), /设备提交的 Trace/);
  assert.equal((await subject.completeNative({ ...nativeTrace, requestId: 'request-identifier' })).state, 'processed');
  const executed = await subject.execute();
  assert.equal(executed.traceId, 'c'.repeat(32));
  assert.equal(executed.text, nativeTrace.text);
  assert.deepEqual(subject.archived, []);
});

test('dispatches both types of team assets as v5 and refuses missing or substituted leader output', async () => {
  const runtime = { platform: 'openjiuwen' as const, agent: 'jiuwen-ee-' + 'a'.repeat(32) };
  for (const kind of ['swarm_skill', 'agent_group'] as const) {
    const collaboration = { mode: 'team' as const, assetRef: { kind, name: 'audit', version: '1' } };
    const subject = fixture(runtime, true, undefined, collaboration);
    const ref = { sessionId: 'web_session', requestId: 'request-identifier', text: 'team answer' };
    await assert.rejects(subject.completeNative({ ...ref, text: ' ' }));
    await assert.rejects(subject.complete({ resourceSpans: [scope(root)] }));
    assert.equal((await subject.completeNative(ref)).state, 'processed');
    assert.equal((await subject.execute()).text, ref.text);
    await assert.rejects(fixture({ ...runtime, agent: 'jiuwenswarm' }, true, undefined, collaboration).execute());
    await assert.rejects(fixture(runtime, false, undefined, collaboration).execute());
  }
});

test('indexes deferred leader and member history through the device and returns the leader output', async () => {
  const runtime = { platform: 'openjiuwen' as const, agent: 'jiuwen-ee-' + 'b'.repeat(32) };
  const collaboration = { mode: 'team' as const, assetRef: { kind: 'swarm_skill' as const, name: 'mail' } };
  const target = fixture(runtime, true, undefined, collaboration);
  const run = { session: 'test', request: 'req', team: 'outer', traceId, rootId, prompt: input.prompt,
    asset: 'mail', source: 'swarm_skill', leaderTime: 5 };
  const member = { team_id: 'outer', role: 'teammate', member_name: 'collector' };
  const teamTrace = encodeTeamHistory([
    { ...member, timestamp: 1, event_type: 'chat.tool_call', tool_call: {
      tool_call_id: 'call', name: 'skill_tool', arguments: '{"skill_name":"read"}' } },
    { ...member, timestamp: 2, event_type: 'chat.tool_result', tool_call_id: 'call', success: true },
    { ...member, team_id: 'other', member_name: 'foreign', timestamp: 3 },
  ], run);
  assert.ok(teamTrace);
  const handler = createEvaluationHandler({ execute: async () =>
    ({ nativeTrace: { sessionId: run.session, requestId: run.request, text: 'leader output' }, teamTrace }) }, { clientId: deviceId });
  const result = await handler({ messageId, attempt, type: deviceEvaluationKind, version: '5', correlationId: input.runId,
    input: { ...input, model: selection.model, traceId, spanId: rootId, runtime, collaboration } });
  assert.ok('trace' in result);
  await target.complete(result.trace);
  const executed = await target.execute();
  assert.equal(executed.text, 'leader output');
  assert.equal(executed.traceId, traceId);
  assert.equal(teamTrace.resourceSpans[0].scopeSpans[0].spans.length, 3);
});

test('preserves the Jiuwen capacity failure for an enterprise ordinary experiment', async () => {
  const enterprise = fixture({ platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) });
  enterprise.fail(jiuwenNoExecutionNodeCode);
  await assert.rejects(enterprise.execute(), (error: ApplicationError) =>
    error.definition.code === jiuwenNoExecutionNodeCode && error.message === '九问企业版暂无可用执行节点。');
  const personal = fixture({ platform: 'openjiuwen', agent: 'jiuwenswarm' });
  personal.fail('DEVICE_MODEL_CONNECTION_FAILED');
  await assert.rejects(personal.execute(), (error: ApplicationError) =>
    error.definition.code === 'DEVICE_MODEL_CONNECTION_FAILED' && error.message.includes('模型地址'));
  personal.fail('DEVICE_OPENCODE_FAILED');
  await assert.rejects(personal.execute(), (error: ApplicationError) => error.definition.code === 'EXPERIMENT_DEVICE_EXECUTION_FAILED');
  personal.fail(jiuwenNoExecutionNodeCode);
  await assert.rejects(personal.execute(), (error: ApplicationError) =>
    error.definition.code === 'EXPERIMENT_DEVICE_EXECUTION_FAILED');
});

test('dispatches the chosen OpenCode Agent and rejects replay when the pinned target is unavailable', async () => {
  const selected = { platform: 'opencode' as const, agent: 'build' };
  const unavailable = fixture(selected);
  unavailable.fail('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  await assert.rejects(unavailable.execute(), (error: ApplicationError) => error.definition.code === 'DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  const ready = fixture(selected);
  await ready.complete({ resourceSpans: [scope(root)] });
  assert.equal((await ready.execute()).traceId, traceId);
  await assert.rejects(fixture(selected, false).execute(), /所选设备或 Agent 当前不可用于实验执行/);
  const skill = { name: 'order-status', version: 2, files: { 'SKILL.md': 'Skill content', 'scripts/status.sh': 'echo Shipped' } };
  const comparison = fixture(selected, true, { skill });
  const loaded = { ...tool, name: 'skill', parentSpanId: rootId, attributes: [
    ...attributes({ 'tool.status': 'completed', 'skill.name': skill.name,
      'agent_insight.skill.content_sha256': createHash('sha256').update(skill.files['SKILL.md']).digest('hex') }),
    { key: 'skill.version', value: { intValue: '2' } },
  ] };
  await assert.rejects(comparison.complete({ resourceSpans: [scope(root)] }), /设备提交的 Trace/);
  const wrong = { ...loaded, attributes: loaded.attributes.map(field => field.key === 'skill.version'
    ? { ...field, value: { intValue: '3' } } : field) };
  await assert.rejects(comparison.complete({ resourceSpans: [scope(root, wrong)] }), /设备提交的 Trace/);
  assert.deepEqual(comparison.archived, []);
  await comparison.complete({ resourceSpans: [scope(root, loaded)] });
  assert.equal((await comparison.execute()).traceId, traceId);

  const control = fixture(selected, true, { skill: null });
  await assert.rejects(control.complete({ resourceSpans: [scope(root, loaded)] }), /设备提交的 Trace/);
  await control.complete({ resourceSpans: [scope(root)] });
  assert.equal((await control.execute()).text, 'agent final answer');

});

test('rejects unrelated, disconnected, or malformed spans before archiving any bytes', async () => {
  const badPackets = [
    ['mixed trace IDs', [root, child, { ...tool, traceId: 'f'.repeat(32) }]],
    ['duplicate span', [root, child, child]],
    ['missing parent', [root, tool]],
    ['second root', [root, { ...child, parentSpanId: undefined }]],
    ['root parent', [{ ...root, parentSpanId: toolId }, child, tool]],
    ['cycle', [root, { ...child, parentSpanId: toolId }, tool]],
    ['self parent', [root, { ...child, parentSpanId: childId }]],
    ['invalid span ID', [root, { ...child, spanId: 'bad' }]],
    ['zero span ID', [root, { ...child, spanId: '0'.repeat(16) }]],
    ['invalid parent ID', [root, { ...child, parentSpanId: 'bad' }]],
    ['incorrect scenario root', [{ ...root, spanId: 'c'.repeat(16) }]],
    ['incorrect root model', [{ ...root, attributes: root.attributes.map(pair =>
      pair.key === 'gen_ai.request.model' ? { ...pair, value: { stringValue: 'different/model' } } : pair) }]],
    ['over limit', [root, ...Array.from({ length: 1_024 }, (_, index) => ({
      ...child, spanId: (index + 1).toString(16).padStart(16, '0'),
    }))]],
  ] as const;
  const subject = fixture();

  for (const [label, spans] of badPackets) {
    await assert.rejects(subject.complete({ resourceSpans: [scope(...spans)] }),
      error => error instanceof ApplicationError && error.definition.code === 'DEVICE_TRACE_INVALID', label);
  }
  await assert.rejects(subject.complete({ resourceSpans: [scope(root)] }, attempt - 1),
    error => error instanceof ApplicationError && error.definition.code === 'DEVICE_COMMAND_ATTEMPT_STALE');
  assert.deepEqual(subject.archived, []);
});

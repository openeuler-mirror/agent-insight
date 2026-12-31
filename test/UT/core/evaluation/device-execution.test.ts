import { encodeTeamHistory } from '../../../../extensions/observation/agent-runtimes/jiuwen/team-history';
import { createEvaluationHandler } from '../../../../apps/client/src/handlers/evaluation-execution';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createDeviceEvaluation, matchesJiuwenExecution } from '../../../../packages/core/evaluation/adapters/device-execution';
import { evaluateExperimentCase } from '../../../../packages/core/evaluation/application/experiments';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { Delivery } from '../../../../packages/core/foundation/device-commands/device-command-service';
import { deviceEvaluationKind, jiuwenNoExecutionNodeCode, type TeamExecution, type DeviceSourceTrial, type DeviceSkillExecution, type NativeEvaluationAgent, type NativeEvaluationTrace } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';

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

const source: DeviceSourceTrial = {
  answerSha256: createHash('sha256').update('agent final answer').digest('hex'),
  manifest: [{ source: '/tmp/answer.txt', destination: 'artifacts/tmp/answer.txt', status: 'ok', type: 'file' }],
  result: { id: 'a2056c1a-94d3-4f32-a7e1-c10df168d359', task_name: 'task', agent_execution: {}, config: {
    environment: { import_path: 'insight_native:NativeEnvironment' }, verifier: { disable: true },
    agent: { import_path: 'opencode_v2:OpenCodeMounted', model_name: selection.model, kwargs: { native_agent: 'build' } },
  } },
};

function fixture(runtime?: NativeEvaluationAgent, targetAvailable = true, skillExecution?: DeviceSkillExecution, storedVersion = '5', onAnswered?: () => void, collaboration?: TeamExecution, dispatchFailed = false, traceWaitMs?: number) {
  const harbor = storedVersion === '5';
  const stored = new Map<string, Buffer>();
  const archived: unknown[] = [];
  let delivery: Delivery = { messageId, state: 'received' };
  let indexed = true;
  let unavailable = false;
  let cancelled = false;
  let raw: Uint8Array | undefined;
  let beforeRead: ((method: 'getReceipt' | 'getRaw') => void) | undefined;
  const create = async (body: AsyncIterable<Uint8Array>) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of body) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const id = createHash('sha256').update(bytes).digest('hex');
    stored.set(id, bytes);
    return { id, projectId: context.projectId, revision: '1', digest: 'sha256:' + id, sizeBytes: bytes.length };
  };
  const commandInput = { ...(onAnswered && { reportAnswerSaved: true }), ...(harbor && { executionMode: 'harbor' }), runId: input.runId, caseId: input.caseId, prompt: input.prompt, timeoutMs: input.timeoutMs,
    traceId, spanId: rootId, model: selection.model, ...(runtime && { runtime }), ...(collaboration && { collaboration }), ...(skillExecution && { skillExecution }) };
  const subject = createDeviceEvaluation({
    traceWaitMs: traceWaitMs ?? (harbor || collaboration ? 0 : undefined),
    resumeDispatched: !harbor && !collaboration,
    async isRunCancelled(ctx, runId) {
      assert.equal(ctx.principalId, device.principalId);
      assert.equal(runId, input.runId);
      return cancelled;
    },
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
        if (dispatchFailed) throw new Error('delivery');
        assert.equal(target, deviceId);
        assert.equal(command.messageId, messageId);
        assert.equal(command.version, storedVersion);
        assert.deepEqual(JSON.parse(stored.get(command.payload.id)!.toString()), commandInput);
        return { id: messageId };
      },
      async getReceipt() { return delivery; },
      async claimNext() { return null; },
      async getCommand(_, target, commandId) {
        assert.equal(target, deviceId);
        assert.equal(commandId, messageId);
        const payload = await create((async function* () { yield Buffer.from(JSON.stringify(commandInput)); })());
        return { messageId, attempt, correlationId: input.runId, type: deviceEvaluationKind, version: storedVersion, payload };
      },
      async acknowledge(_, target, id, ack) {
        assert.equal(target, deviceId);
        assert.equal(id, messageId);
        assert.equal(ack.attempt, attempt);
        assert.equal(ack.resultSaved, true);
        return delivery = { messageId, state: 'received', resultSaved: true };
      },
      async complete(_, target, commandId, result) {
        assert.equal(target, deviceId);
        assert.equal(commandId, messageId);
        assert.equal(result.attempt, attempt);
        assert.equal(result.outcome, 'processed');
        if (delivery.state === 'processed' && delivery.result?.digest !== result.result?.digest) {
          throw new ApplicationError({ code: 'DEVICE_COMMAND_RESULT_CONFLICT', category: 'conflict',
            safeMessage: 'A different result is already stored.', retryable: false });
        }
        delivery = { messageId, state: 'processed', result: result.result };
        return delivery;
      },
    },
    observation: {
      async acceptOtlp(owner, bytes, key, _wire, metadata) {
        assert.equal(owner.principalId, 'experiment-owner');
        assert.equal(metadata?.captureUsername, 'experiment-user');
        assert.equal(key, 'device-execution:' + messageId);
        raw = bytes;
        archived.push(JSON.parse(Buffer.from(bytes).toString('utf8')));
        return receipt;
      },
      async getReceipt(owner, id) {
        assert.equal(owner.principalId, 'experiment-owner');
        assert.equal(id, receipt.receiptId);
        beforeRead?.('getReceipt');
        const sha256 = raw ? createHash('sha256').update(raw).digest('hex') : receipt.sha256;
        return { ...receipt, sha256, state: indexed ? receipt.state : 'accepted' as const };
      },
      async getRaw(owner, id) {
        assert.equal(owner.principalId, 'experiment-owner');
        assert.equal(id, receipt.receiptId);
        beforeRead?.('getRaw');
        assert.ok(raw);
        return raw;
      },
    },
    async validateTarget(_, runId, picked, needsSkillSnapshot, _conversation, _parallel, selectedTeam) {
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
    async traceUsername(owner) {
      assert.equal(owner.principalId, 'experiment-owner');
      return 'experiment-user';
    },
    async resolveNativeTrace(owner, reference, enterprise, team) {
      assert.equal(team, !!collaboration);
      assert.equal(owner.principalId, 'experiment-owner');
      assert.equal(enterprise, true);
      if (unavailable) throw new ApplicationError({ code: 'TRACE_ANALYTICAL_UNAVAILABLE',
        category: 'unavailable', safeMessage: 'temporarily unavailable', retryable: true });
      if (!indexed) return;
      assert.equal(reference.sessionId, 'web_session');
      assert.equal(reference.requestId, 'request-identifier');
      return { traceId: 'c'.repeat(32), text: reference.text };
    },
  });

  return {
    executor: subject.executor,
    onTraceRead: (callback: typeof beforeRead) => { beforeRead = callback; },
    saved: (progress: string) => subject.gateway.answerSaved(device, deviceId, messageId, attempt, progress),
    deferIndex: () => { indexed = false; },
    cancel: () => { cancelled = true; },
    stops: (deliveryAttempt = attempt) => subject.gateway.stops(device, deviceId, { messageId, attempt: deliveryAttempt }),
    complete: (trace: unknown, deliveryAttempt = attempt, sourceTrial?: DeviceSourceTrial) => subject.gateway.complete(device, deviceId, {
      messageId, attempt: deliveryAttempt, outcome: 'processed', trace, sourceTrial,
    }),
    failIndex: () => { unavailable = true; },
    restoreIndex: () => { indexed = true; unavailable = false; },
    resolveSourceTrace: subject.resolveSourceTrace,
    completeNative: (nativeTrace: NativeEvaluationTrace, sourceTrial?: DeviceSourceTrial) => subject.gateway.complete(device, deviceId, {
      messageId, attempt, outcome: 'processed', nativeTrace, sourceTrial,
    }),
    fail: (code: string) => {
      delivery = { messageId, state: 'failed', error: { code, message: 'internal device message', error_id: 'device-error',
        request_id: 'device-request', retryable: false } };
    },
    execute: (needsTrace = true) => subject.executor.executeCase(context, {
      needsTrace, onAnswered,
      ...input, deviceSelection: { ...selection, ...runtime }, skillExecution, collaboration,
    }),
    archived,
  };
}

test('archives one complete device Trace across resources and scopes and returns the recorded root output for scoring', async () => {
  const subject = fixture();
  const trace = { resourceSpans: [scope(tool), { scopeSpans: [{ spans: [child] }, { spans: [root] }] }] };

  await assert.rejects(subject.complete(trace));
  assert.equal((await subject.complete(trace, attempt, source)).state, 'processed');
  assert.deepEqual(subject.archived, [trace]);

  const executed = await subject.execute();
  assert.equal(executed.text, 'agent final answer');
  assert.equal(executed.traceId, traceId);
});

test('keeps old single-span device results readable', async () => {
  const subject = fixture(undefined, true, undefined, '1');
  await subject.complete({ resourceSpans: [scope(root)] });
  assert.equal((await subject.execute()).text, 'agent final answer');
});

test('restores a v2 Jiuwen enterprise run and scores the answer only when its own Trace resolves', async () => {
  const subject = fixture({ platform: 'openjiuwen', agent: 'jiuwen-ee-' + 'a'.repeat(32) }, true, undefined, '2');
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
  assert.equal(matchesJiuwenExecution({ ...leader, attributes: { ...leader.attributes,
    'agentteam.session.id': ref.sessionId, 'gen_ai.conversation.id': 'other' } }, ref, true, undefined, true), false);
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

const resultConflict = (error: ApplicationError) => error.definition.code === 'DEVICE_COMMAND_RESULT_CONFLICT';

test('dispatches both types of team assets as v6 and refuses missing or substituted leader output', async () => {
  const runtime = { platform: 'openjiuwen' as const, agent: 'jiuwen-ee-' + 'a'.repeat(32) };
  for (const kind of ['swarm_skill', 'agent_group'] as const) {
    const collaboration = { mode: 'team' as const, assetRef: { kind, name: 'audit', version: '1' } };
    const subject = fixture(runtime, true, undefined, '6', undefined, collaboration);
    const ref = { sessionId: 'web_session', requestId: 'request-identifier', text: 'team answer' };
    await assert.rejects(subject.completeNative({ ...ref, text: ' ' }));
    await assert.rejects(subject.complete({ resourceSpans: [scope(root)] }));
    const original = await subject.completeNative(ref);
    assert.equal(original.state, 'processed');
    assert.deepEqual(await subject.completeNative({ ...ref }), original);
    await assert.rejects(subject.completeNative({ ...ref, teamEvidence: 'unavailable' }), resultConflict);
    const race = fixture(runtime, true, undefined, '6', undefined, collaboration);
    const replies = await Promise.allSettled([race.completeNative(ref), race.completeNative({ ...ref, text: 'changed' })]);
    assert.equal(replies.filter(r => r.status === 'fulfilled').length, 1);
    assert.ok(replies.some(r => r.status === 'rejected' && resultConflict(r.reason)));
    assert.equal((await subject.execute()).text, ref.text);
    for (const issue of ['deferIndex', 'failIndex'] as const) {
      const delayed = fixture(runtime, true, undefined, '6', undefined, collaboration);
      delayed[issue]();
      const text = '交付'.repeat(20_000);
      await delayed.completeNative({ ...ref, text, teamEvidence: 'unavailable' });
      const preserved = await delayed.execute();
      assert.equal(preserved.text, text);
      assert.equal(preserved.traceUnavailable, true);
      assert.equal(preserved.traceId, undefined);
    }
    await assert.rejects(fixture({ ...runtime, agent: 'jiuwenswarm' }, true, undefined, '6', undefined, collaboration).execute());
    await assert.rejects(fixture(runtime, false, undefined, '6', undefined, collaboration).execute());
  }
});

test('indexes deferred leader and member history through the device and returns the leader output', async t => {
  const runtime = { platform: 'openjiuwen' as const, agent: 'jiuwen-ee-' + 'b'.repeat(32) };
  const collaboration = { mode: 'team' as const, assetRef: { kind: 'swarm_skill' as const, name: 'mail' } };
  const target = fixture(runtime, true, undefined, '6', undefined, collaboration);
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
  const result = await handler({ messageId, attempt, type: deviceEvaluationKind, version: '6', correlationId: input.runId,
    input: { ...input, model: selection.model, traceId, spanId: rootId, runtime, collaboration } });
  assert.ok('trace' in result);
  let now = Date.now();
  const clock = t.mock.method(Date, 'now', () => ++now);
  try {
    const race = fixture(runtime, true, undefined, '6', undefined, collaboration);
    const [a, b] = await Promise.all([race.complete(result.trace), race.complete(structuredClone(result.trace))]);
    assert.deepEqual(a, b);
    const first = await target.complete(result.trace);
    now += 60_000;
    assert.deepEqual(await target.complete(structuredClone(result.trace)), first);
    const changed = JSON.parse(JSON.stringify(result.trace).replace('leader output', 'different output'));
    await assert.rejects(target.complete(changed), resultConflict);
    const modified = JSON.parse(JSON.stringify(result.trace));
    modified.resourceSpans[0].scopeSpans[0].spans[1].name = 'other member';
    await assert.rejects(target.complete(modified), resultConflict);
    await assert.rejects(target.complete(result.trace, attempt - 1),
      (error: ApplicationError) => error.definition.code === 'DEVICE_COMMAND_ATTEMPT_STALE');
    await assert.rejects(target.completeNative({ sessionId: run.session, requestId: run.request, text: 'leader output' }), resultConflict);
    assert.equal(target.archived.length, 1);
  } finally { clock.mock.restore(); }
  const executed = await target.execute();
  assert.equal(executed.text, 'leader output');
  assert.equal(executed.traceId, traceId);
  const conflict = structuredClone(result.trace) as typeof teamTrace;
  conflict.resourceSpans[0].scopeSpans[0].spans[0].attributes.push(...attributes({ 'agentteam.session.id': 'other' }));
  await assert.rejects(fixture(runtime, true, undefined, '6', undefined, collaboration).complete(conflict), /设备提交的 Trace/);
  const outage = (method: 'getReceipt' | 'getRaw') => new ApplicationError({
    code: method === 'getReceipt' ? 'TRACE_STORAGE_UNAVAILABLE' : 'TRACE_ARTIFACT_UNAVAILABLE',
    category: 'unavailable', safeMessage: 'temporary outage', retryable: true,
  });
  for (const method of ['native', 'getReceipt', 'getRaw'] as const) {
    const recorded = fixture(runtime, true, undefined, '6', undefined, collaboration);
    const ack: Delivery = method === 'native'
      ? await recorded.completeNative({ sessionId: 'web_session', requestId: 'request-identifier', text: 'leader output' })
      : await recorded.complete(result.trace);
    assert.equal(ack.state, 'processed');
    if (method === 'native') recorded.failIndex();
    else recorded.onTraceRead(read => { if (read === method) throw outage(read); });
    let calls = 0;
    const evaluator = { key: 'answer', version: '1.0.0' };
    const item = { id: input.caseId, input: input.prompt, reference: 'leader output' };
    const [answer, team] = await evaluateExperimentCase(context, input.runId, item, [{
      ...evaluator, required: ['output'], async evaluate(_, row) {
        calls++;
        assert.equal(row.output, 'leader output');
        return { caseId: row.caseId, evaluator, status: 'scored', score: 100, minimum: 0, maximum: 100 };
      },
    }, {
      key: 'preset-team-checks', version: '1.0.0', required: ['trajectory'],
      async evaluate() { return assert.fail('Missing evidence cannot grade a handoff'); },
    }], recorded.executor, { ...selection, ...runtime }, async () => assert.fail('Unavailable history must not be frozen'),
    undefined, undefined, { collaboration, agentTimeoutSeconds: 1 });
    assert.equal(calls, 1, method);
    assert.equal(answer.score, 100);
    assert.equal(answer.actualOutput, 'leader output');
    assert.equal(team.status, 'unscored');
    assert.equal(team.reason, 'EXPERIMENT_TEAM_EVIDENCE_UNAVAILABLE');
  }
  const retry = fixture(runtime, true, undefined, '6', undefined, collaboration, false, 120_000);
  await retry.complete(result.trace);
  const reads: string[] = [];
  retry.onTraceRead(method => {
    if (!reads.includes(method)) { reads.push(method); throw outage(method); }
  });
  assert.equal((await retry.execute()).traceUnavailable, undefined);
  assert.deepEqual(reads, ['getReceipt', 'getRaw']);
  assert.equal(retry.archived.length, 1);
  for (const error of [
    new ApplicationError({ code: 'TRACE_ACCESS_DENIED', category: 'forbidden', safeMessage: 'denied', retryable: false }),
    new ApplicationError({ code: 'TRACE_ARTIFACT_DAMAGED', category: 'internal', safeMessage: 'damaged', retryable: false }),
    new ApplicationError({ code: 'TRACE_INVALID', category: 'unavailable', safeMessage: 'fatal', retryable: false }),
  ]) {
    target.onTraceRead(() => { throw error; });
    await assert.rejects(target.execute(), e => e === error);
  }
  const abort = new AbortController();
  target.onTraceRead(method => { abort.abort(); throw outage(method); });
  await assert.rejects(target.executor.executeCase({ ...context, signal: abort.signal }, {
    ...input, deviceSelection: { ...selection, ...runtime }, collaboration,
  }), { name: 'AbortError' });
  assert.equal(teamTrace.resourceSpans[0].scopeSpans[0].spans.length, 3);
  // A complete receipt can still be queued after 10s. Only the configured deadline may stop polling.
  const delayed = fixture(runtime, true, undefined, '6', undefined, collaboration, false, 120_000);
  delayed.deferIndex();
  await delayed.complete(result.trace);
  const receivedAt = Date.now();
  const time = t.mock.method(Date, 'now', () => receivedAt + 11_000);
  const timer = setTimeout(delayed.restoreIndex, 50);
  try {
    const ready = await delayed.execute();
    assert.equal(ready.traceUnavailable, undefined);
    assert.equal(ready.text, 'leader output');
    assert.equal(ready.traceId, traceId);
    delayed.deferIndex();
    time.mock.mockImplementation(() => receivedAt + 121_000);
    const expired = await delayed.execute();
    assert.equal(expired.traceUnavailable, true);
    assert.equal(expired.text, 'leader output');
  } finally {
    time.mock.restore();
    clearTimeout(timer);
  }
  const trial = { member: 'collector', skill: { name: 'read', version: 1, files: { 'SKILL.md': 'candidate' } } };
  const trialRun = { ...run, trial: { ...trial, directory: '/session' } };
  const call = { ...member, timestamp: 1, event_type: 'chat.tool_call', tool_call: {
    tool_call_id: 'read', name: 'read_file', arguments: { file_path: '/session/SKILL.md' } } };
  const read = { ...member, timestamp: 2, event_type: 'chat.tool_result', tool_call_id: 'read',
    tool_name: 'read_file', success: true, truncated: true, rendered_result: '     1\tcandidate',
    result: "success=True data={'content': '     1\\tcandidate', 'file_path': '/sess" };
  for (const row of [{ member_name: 'other' }, { success: false }, { rendered_result: '     1\tcand' },
    { result: 'unrelated' }, { timestamp: 0.5 }]) {
    assert.equal(encodeTeamHistory([call, { ...read, ...row }], trialRun), undefined);
  }
  assert.equal(encodeTeamHistory([call, read, { ...call, tool_call: {
    tool_call_id: 'old', name: 'skill_tool', arguments: { skill_name: 'read' } } }], trialRun), undefined);
  const trialTrace = encodeTeamHistory([call, read], trialRun);
  assert.ok(trialTrace);
  const replay = { ...collaboration, trial };
  const gateway = fixture(runtime, true, undefined, '6', undefined, replay);
  await assert.rejects(gateway.completeNative({ sessionId: 'web_session', requestId: 'request-identifier', text: 'unverified' }));
  await assert.rejects(gateway.complete(result.trace));
  const trialHandler = createEvaluationHandler({ execute: async () =>
    ({ nativeTrace: { sessionId: run.session, requestId: run.request, text: 'verified' }, teamTrace: trialTrace }) }, { clientId: deviceId });
  const answer = await trialHandler({ messageId, attempt, type: deviceEvaluationKind, version: '6', correlationId: input.runId,
    input: { ...input, model: selection.model, traceId, spanId: rootId, runtime, collaboration: replay } });
  assert.ok('trace' in answer);
  await gateway.complete(answer.trace);
  assert.equal((await gateway.execute()).text, 'verified');
  gateway.onTraceRead(method => { throw outage(method); });
  await assert.rejects(gateway.execute(), (error: ApplicationError) => error.definition.code === 'TRACE_STORAGE_UNAVAILABLE');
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
  const preparing = fixture(selected);
  for (const code of ['DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE', 'DEVICE_HARBOR_INSTALL_FAILED', 'DEVICE_HARBOR_PREPARATION_UNAVAILABLE']) {
    preparing.fail(code);
    await assert.rejects(preparing.execute(), (error: ApplicationError) =>
      error.definition.code === code && error.message.includes('Harbor'));
  }
  const unavailable = fixture(selected);
  unavailable.fail('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  await assert.rejects(unavailable.execute(), (error: ApplicationError) => error.definition.code === 'DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  const ready = fixture(selected);
  await ready.complete({ resourceSpans: [scope(root)] }, attempt, source);
  assert.equal((await ready.execute()).traceId, traceId);
  await assert.rejects(fixture(selected, false).execute(), /所选设备或 Agent 当前不可用于实验执行/);
  const skill = { name: 'order-status', version: 2, files: { 'SKILL.md': 'Skill content', 'scripts/status.sh': 'echo Shipped' } };
  await assert.rejects(fixture(selected, true, { skill }, '5', undefined, undefined, true).execute(),
    (error: ApplicationError) => error.definition.code === 'EXPERIMENT_SKILL_DISPATCH_FAILED');
  for (const code of ['DEVICE_SKILL_ISOLATION_UNAVAILABLE', 'DEVICE_SKILL_NOT_VERIFIED']) {
    const failed = fixture(selected, true, { skill });
    failed.fail(code);
    await assert.rejects(failed.execute(), (error: ApplicationError) => error.definition.code === code);
  }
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
  await comparison.complete({ resourceSpans: [scope(root, loaded)] }, attempt, source);
  assert.equal((await comparison.execute()).traceId, traceId);

  const control = fixture(selected, true, { skill: null });
  await assert.rejects(control.complete({ resourceSpans: [scope(root, loaded)] }), /设备提交的 Trace/);
  await control.complete({ resourceSpans: [scope(root)] }, attempt, source);
  assert.equal((await control.execute()).text, 'agent final answer');

  function deviceSource(agent: string, import_path: string) {
    return { ...source, result: { ...source.result, config: { ...source.result.config,
      agent: { import_path, model_name: selection.model, kwargs: { device_agent: agent } } } } };
  }
  const xiaoo = fixture({ platform: 'xiaoo', agent: 'xiaoo' }, true, { skill });
  await xiaoo.complete({ resourceSpans: [scope(root, loaded)] }, attempt, deviceSource('xiaoo', 'xiaoo_agent:XiaoO'));
  assert.equal((await xiaoo.execute()).text, 'agent final answer');
  const agent = 'jiuwen-ee-' + 'a'.repeat(32);
  const gateway = fixture({ platform: 'openjiuwen', agent }, true, { skill });
  const receipt = deviceSource(agent, 'jiuwen_enterprise_agent:JiuwenEnterprise');
  const ref = { sessionId: 'web_session', requestId: 'request-identifier', text: 'agent final answer' };
  const evidence = { name: skill.name, version: skill.version, contentSha256: createHash('sha256').update(skill.files['SKILL.md']).digest('hex') };
  for (const skillEvidence of [undefined, null, { ...evidence, version: 1 }, { ...evidence, contentSha256: '0'.repeat(64) }]) {
    await assert.rejects(gateway.completeNative({ ...ref, skillEvidence }, receipt), /设备提交的 Trace/);
  }
  await gateway.completeNative({ ...ref, skillEvidence: evidence }, receipt);
  assert.equal((await gateway.execute()).text, ref.text);
  const baseline = fixture({ platform: 'openjiuwen', agent }, true, { skill: null });
  await assert.rejects(baseline.completeNative({ ...ref, skillEvidence: evidence }, receipt), /设备提交的 Trace/);
  await baseline.completeNative({ ...ref, skillEvidence: null }, receipt);
  assert.equal((await baseline.execute()).text, ref.text);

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

test('only an explicitly cancelled Harbor run stops its current device delivery', async () => {
  const runtime = { platform: 'opencode' as const, agent: 'build' };
  const subject = fixture(runtime);
  assert.deepEqual(await subject.stops(), []);
  subject.cancel();
  assert.deepEqual(await subject.stops(attempt - 1), []);
  assert.deepEqual(await subject.stops(), [{ messageId, attempt }]);
  const legacy = fixture(runtime, true, undefined, '2');
  legacy.cancel();
  assert.deepEqual(await legacy.stops(), []);
});

test('Harbor dispatch checks answer and agent identity, deduplicates receipts and expires missing Trace evidence', async () => {
  const runtime = { platform: 'opencode' as const, agent: 'build' };
  const subject = fixture(runtime);
  const trace = { resourceSpans: [scope(root)] };
  await assert.rejects(subject.complete(trace));
  await assert.rejects(subject.complete(trace, attempt, { ...source, answerSha256: 'a'.repeat(64) }));
  await assert.rejects(subject.complete(trace, attempt, { ...source, manifest: [{ ...source.manifest[0], destination: '../answer' }] }));
  await assert.rejects(fixture({ ...runtime, agent: 'plan' }).complete(trace, attempt, source));
  const done = await subject.complete(trace, attempt, source);
  assert.deepEqual(await subject.complete(trace, attempt, source), done);
  assert.equal(subject.archived.length, 1);
  const immediate = await subject.execute(false);
  assert.equal(immediate.text, 'agent final answer');
  assert.ok(immediate.sourceTrial?.digest);
  assert.equal((await subject.execute(true)).traceUnavailable, undefined);
  subject.deferIndex();
  const late = await subject.execute(true);
  assert.equal(late.traceUnavailable, true);
  assert.deepEqual(late.sourceTrial, immediate.sourceTrial);

  const enterprise = fixture({ platform: 'openjiuwen', agent: 'jiuwenswarm-enterprise' });
  enterprise.deferIndex();
  const result = structuredClone(source.result);
  Object.assign(result.config as object, { agent: { import_path: 'jiuwen_enterprise_agent:JiuwenEnterprise',
    model_name: selection.model, kwargs: { device_agent: 'jiuwenswarm-enterprise' } } });
  await enterprise.completeNative({ sessionId: 'web_session', requestId: 'request-identifier', text: 'agent final answer' }, { ...source, result });
  const waiting = await enterprise.execute();
  assert.equal(waiting.traceUnavailable, true);
  assert.ok(waiting.sourceTrial);
  enterprise.failIndex();
  const answer = await enterprise.execute(false);
  assert.equal(answer.text, 'agent final answer');
  assert.equal(answer.traceUnavailable, true);
  assert.deepEqual(answer.sourceTrial, waiting.sourceTrial);
  enterprise.restoreIndex();
  await assert.rejects(enterprise.resolveSourceTrace(context, waiting.sourceTrial));
  assert.equal(await enterprise.resolveSourceTrace({ ...context, principalId: 'experiment-owner' }, waiting.sourceTrial), 'c'.repeat(32));
});

test('saved progress frees one answer slot, but only a validated RESULT supplies the answer', { timeout: 5000 }, async () => {
  const ready = Promise.withResolvers<void>();
  let released = 0;
  const subject = fixture({ platform: 'opencode', agent: 'build' }, true, undefined, '5', () => {
    released++;
    ready.resolve();
  });
  await assert.rejects(subject.saved('invalid'));
  await subject.saved('answer_saved');
  const output = subject.execute(false);
  await ready.promise;
  assert.equal(subject.archived.length, 0);
  await subject.saved('answer_saved');
  await subject.complete({ resourceSpans: [scope(root)] }, attempt, source);
  assert.equal((await output).text, 'agent final answer');
  assert.equal(released, 1);
});

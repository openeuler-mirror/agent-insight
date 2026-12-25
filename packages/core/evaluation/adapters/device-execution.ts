import type { ExperimentDeviceSelection } from '../interfaces/experiment-service';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { DeviceCommandDeliveryService, DeviceCommandService } from '../../foundation/device-commands/device-command-service';
import type { Ack } from '../../foundation/device-protocol';
import { teamDeviceEvaluationVersion, isTeamExecution, deviceExecutionFailures, conversationDeviceEvaluationVersion, isExecutionConversation, deviceEvaluationKind, isDeviceSkillExecution, isEnterpriseEvaluationAgent, isNativeEvaluationAgent, jiuwenNoExecutionNodeCode, maximumDeviceEvaluationResultBytes, maximumDeviceEvaluationTraceSpans, nativeDeviceEvaluationVersion, skillDeviceEvaluationVersion,
  type DeviceEvaluationCommand, type DeviceEvaluationInput, type DeviceEvaluationResult, type NativeEvaluationTrace } from '../../foundation/device-protocol/evaluation-execution';
import type { ArtifactStore } from '../../foundation/storage';
import type { ObservationService, ObservationSpan } from '../../observation/interfaces/trace-service';
import { experimentError } from '../validation/experiment-input';
import type { ExperimentExecutor } from '../interfaces/experiment-service';

const invalid = () => experimentError('DEVICE_TRACE_INVALID', 'invalid-input', '设备提交的 Trace 与该执行命令不匹配。');
const stale = () => experimentError('DEVICE_COMMAND_ATTEMPT_STALE', 'conflict', '该命令的投递次数已经失效。');

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length === 0) throw invalid();
  return value;
}

export function matchesJiuwenExecution(span: ObservationSpan, reference: Pick<NativeEvaluationTrace, 'sessionId' | 'requestId'>,
  enterprise: boolean, framework?: string, team = false) {
  const a = span.attributes;
  if (!span.endTimeUnixNano || (a['agentteam.session.id'] ?? a['gen_ai.conversation.id']) !== reference.sessionId) return false;
  if (!enterprise) return !span.parentSpanId && (framework === 'jiuwen' || framework === 'openjiuwen' || framework === 'jiuwenswarm');
  const role = a['openjiuwen.execution.subject.kind'];
  if (!reference.requestId || role !== (team ? 'team_leader' : 'main_agent') ||
      a['openjiuwen.request.id'] !== reference.requestId) return false;
  // Older indexed invocations lost their native root flag when attached to a session.
  if (a['openjiuwen.trace.root'] === true || (a['agent_insight.session_turn'] === true &&
      a['openjiuwen.trajectory.record.kind'] === 'turn')) return a['openjiuwen.trace.complete'] === true;
  return !span.parentSpanId && span.name.startsWith('team.') && a['openjiuwen.trace.complete'] !== false;
}

function isSpanId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{16}$/.test(value) && value !== '0000000000000000';
}

function checkTrace(value: unknown, expected: DeviceEvaluationInput, clientId: string) {
  let root: Record<string, unknown> | undefined;
  const skillCalls: Record<string, unknown>[] = [];
  const spanIds = new Set<string>();
  const children = new Map<string, string[]>();
  for (const resource of list(record(value).resourceSpans)) {
    for (const scope of list(record(resource).scopeSpans)) {
      for (const item of list(record(scope).spans)) {
        const span = record(item);
        const { spanId, parentSpanId } = span;
        if (span.traceId !== expected.traceId || !isSpanId(spanId) ||
          spanIds.has(spanId) || spanIds.size >= maximumDeviceEvaluationTraceSpans) throw invalid();
        spanIds.add(spanId);
        if (expected.skillExecution && span.name === 'skill') skillCalls.push(span);
        if (spanId === expected.spanId) {
          if (parentSpanId != null && parentSpanId !== '') throw invalid();
          root = span;
        } else {
          if (!isSpanId(parentSpanId)) throw invalid();
          const siblings = children.get(parentSpanId);
          if (siblings) siblings.push(spanId);
          else children.set(parentSpanId, [spanId]);
        }
      }
    }
  }
  if (!root || !Array.isArray(root.attributes) || root.attributes.length > (expected.skillExecution || expected.conversation || expected.collaboration ? 24 : 16)) throw invalid();

  // With unique Span IDs and one parent per child, a cycle cannot be reachable from the root.
  const pending = [expected.spanId];
  let reachable = 0;
  while (pending.length) {
    const descendants = children.get(pending.pop()!);
    reachable++;
    if (descendants) pending.push(...descendants);
  }
  if (reachable !== spanIds.size) throw invalid();

  const fields = root.attributes.map(record);
  if (new Set(fields.map(field => field.key)).size !== fields.length) throw invalid();
  function stringValue(key: string) {
    return record(fields.find(field => field.key === key)?.value).stringValue;
  }
  if (stringValue('evaluation.run_id') !== expected.runId || stringValue('evaluation.case_id') !== expected.caseId ||
    stringValue('device.id') !== clientId ||
    (expected.model !== undefined && stringValue('gen_ai.request.model') !== expected.model)) throw invalid();
  if (expected.collaboration) {
    const asset = expected.collaboration.assetRef;
    const session = stringValue('gen_ai.conversation.id');
    if (!session || session !== stringValue('task.id') || !stringValue('openjiuwen.request.id') ||
        !stringValue('agentteam.team.id') || stringValue('openjiuwen.execution.subject.kind') !== 'team_leader' ||
        stringValue('evaluation.team.evidence') !== 'team.history.get' || stringValue('input') !== expected.prompt ||
        stringValue('evaluation.team.source') !== asset.kind || stringValue('evaluation.team.asset') !== asset.name) throw invalid();
  }
  if (expected.skillExecution) {
    const snapshot = expected.skillExecution.skill;
    const loaded = skillCalls.filter(span => Array.isArray(span.attributes) && span.attributes.some(
      field => field?.key === 'tool.status' && field.value?.stringValue === 'completed'));
    const digest = snapshot && createHash('sha256').update(snapshot.files['SKILL.md']).digest('hex');
    const verified = snapshot && loaded.length > 0 && loaded.every(span => {
      const fields = new Map((span.attributes as unknown[]).map(field => {
        const { key, value } = record(field);
        return [key, record(value)];
      }));
      return fields.get('skill.name')?.stringValue === snapshot.name &&
        fields.get('skill.version')?.intValue === String(snapshot.version) &&
        fields.get('agent_insight.skill.content_sha256')?.stringValue === digest;
    });
    if (snapshot ? !verified : loaded.length > 0) throw invalid();
  }
  if (expected.conversation) {
    const session = stringValue('gen_ai.conversation.id');
    if (typeof session !== 'string' || !session || stringValue('task.id') !== session ||
      stringValue('evaluation.completed_turn_ids') !== JSON.stringify(expected.conversation.turns.map(turn => turn.id))) throw invalid();
  }
  const output = stringValue('output');
  const start = root.startTimeUnixNano;
  const end = root.endTimeUnixNano;
  if (typeof output !== 'string' || !output.trim() || typeof start !== 'string' || typeof end !== 'string' ||
    !/^\d{1,20}$/.test(start) || !/^\d{1,20}$/.test(end) || BigInt(start) > BigInt(end)) throw invalid();
  return output;
}

interface Options {
  clientId?: string;
  artifacts: ArtifactStore;
  commands: DeviceCommandService & DeviceCommandDeliveryService;
  observation: Pick<ObservationService, 'acceptOtlp' | 'getReceipt' | 'getRaw'>;
  validateTarget?: (context: WorkspaceContext, runId: string, selection: ExperimentDeviceSelection, requireSkillSnapshot: boolean, requireConversation: boolean, collaboration?: DeviceEvaluationInput['collaboration']) => Promise<boolean>;
  traceOwner?: (context: WorkspaceContext, runId: string) => Promise<string | undefined>;
  resolveNativeTrace?: (context: WorkspaceContext, reference: NativeEvaluationTrace, enterprise: boolean, team: boolean) => Promise<{ traceId: string; text: string } | undefined>;
}

interface ArchivedDeviceTrace {
  receiptId: string;
  traceId: string;
  ownerPrincipalId?: string;
}

export function createDeviceEvaluation({ clientId, artifacts, commands, observation, traceOwner, resolveNativeTrace, validateTarget }: Options) {
  function put(context: WorkspaceContext, value: unknown) {
    async function* content() { yield Buffer.from(JSON.stringify(value)); }
    return artifacts.put(context, content());
  }

  async function read<T>(context: WorkspaceContext, artifact: ArtifactRef): Promise<T> {
    if (artifact.sizeBytes > maximumDeviceEvaluationResultBytes) throw invalid();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of await artifacts.read(context, artifact)) {
      bytes += chunk.length;
      if (bytes > artifact.sizeBytes) throw invalid();
      chunks.push(chunk);
    }
    if (bytes !== artifact.sizeBytes) throw invalid();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as T;
  }

  function checkKind(command: { type: string; version: string }) {
    if (command.type !== deviceEvaluationKind || (command.version !== '1' && command.version !== nativeDeviceEvaluationVersion && command.version !== skillDeviceEvaluationVersion && command.version !== conversationDeviceEvaluationVersion && command.version !== teamDeviceEvaluationVersion)) {
      throw experimentError('DEVICE_COMMAND_KIND_UNSUPPORTED', 'unsupported-operation', '当前设备入口只处理实验执行命令。');
    }
  }

  const executor: ExperimentExecutor = {
    key: clientId ? 'device' : 'registered-device',
    version: '1.0.0',
    requiresDeviceSelection: !clientId,
    async executeCase(context, { runId, caseId, prompt, timeoutMs, parallelCases, waitingForTrace, deviceSelection, skillExecution, conversation, collaboration }) {
      const target = clientId ?? deviceSelection?.clientId;
      const selectedAgent = deviceSelection && { platform: deviceSelection.platform, agent: deviceSelection.agent };
      const native = !clientId && isNativeEvaluationAgent(selectedAgent) ? selectedAgent : undefined;
      if (collaboration && (!isTeamExecution(collaboration) || native?.platform !== 'openjiuwen' ||
        !isEnterpriseEvaluationAgent(native.agent) || conversation || skillExecution)) throw invalid();
      if (conversation && (native?.platform !== 'opencode' || !isExecutionConversation(conversation) || conversation.turns[0].input !== prompt || skillExecution)) throw invalid();
      if (skillExecution && (native?.platform !== 'opencode' || !isDeviceSkillExecution(skillExecution))) throw invalid();
      if (!target || deviceSelection && (deviceSelection.clientId !== target ||
          (!native && !(deviceSelection.platform === 'opencode' && deviceSelection.agent === 'opencode')) ||
          validateTarget && !await validateTarget(context, runId, deviceSelection, Boolean(skillExecution), Boolean(conversation), collaboration))) {
        throw experimentError('EXPERIMENT_DEVICE_TARGET_UNAVAILABLE', 'invalid-input', '所选设备或 Agent 当前不可用于实验执行。');
      }
      const messageId = createHash('sha256').update(JSON.stringify([context.projectId, runId, caseId])).digest('hex');
      const traceId = messageId.slice(0, 32);
      const spanId = messageId.slice(32, 48);
      const model = deviceSelection?.model;
      const input: DeviceEvaluationInput = { runId, caseId, prompt, timeoutMs, traceId, spanId, ...(parallelCases && { parallelCases }), ...(model && { model }),
        ...(collaboration && { collaboration }), ...(conversation && { conversation }), ...(native && { runtime: native }), ...(skillExecution && { skillExecution }) };
      const payload = await put(context, input);
      await commands.enqueue(context, target, { messageId, correlationId: runId, payload, type: deviceEvaluationKind,
        version: collaboration ? teamDeviceEvaluationVersion : conversation ? conversationDeviceEvaluationVersion : skillExecution ? skillDeviceEvaluationVersion : native ? nativeDeviceEvaluationVersion : '1' }, messageId);

      const deadline = performance.now() + timeoutMs + 150_000;
      let awaitingTrace = false;
      while (performance.now() < deadline) {
        context.signal?.throwIfAborted();
        const delivery = await commands.getReceipt(context, target, messageId);
        if (delivery.state === 'failed') {
          const cause = { deviceCode: delivery.error.code, deviceErrorId: delivery.error.error_id };
          if (delivery.error.code === jiuwenNoExecutionNodeCode && native?.platform === 'openjiuwen' && isEnterpriseEvaluationAgent(native.agent)) {
            throw experimentError(jiuwenNoExecutionNodeCode, 'unavailable', '九问企业版暂无可用执行节点。', false, cause);
          }
          const code = delivery.error.code;
          const platform = native?.platform ?? 'opencode';
          if (Object.hasOwn(deviceExecutionFailures, code) &&
              ((platform === 'opencode' && code.startsWith('DEVICE_OPENCODE_')) ||
               (platform === 'openjiuwen' && code.startsWith('DEVICE_JIUWEN_')) ||
               (['opencode', 'openjiuwen'].includes(platform) && code.startsWith('DEVICE_MODEL_')))) {
            throw experimentError(code, 'upstream-failure', deviceExecutionFailures[code as keyof typeof deviceExecutionFailures], false, cause);
          }
          throw experimentError('EXPERIMENT_DEVICE_EXECUTION_FAILED', 'upstream-failure', '设备未能完成 Agent 执行。', false,
            cause);
        }
        if (delivery.state === 'processed') {
          if (!awaitingTrace) {
            await waitingForTrace?.();
            awaitingTrace = true;
          }
          if (!delivery.result) throw invalid();
          const archived = await read<ArchivedDeviceTrace | { nativeTrace: NativeEvaluationTrace; ownerPrincipalId?: string }>(context, delivery.result);
          if ('nativeTrace' in archived) {
            if (native?.platform !== 'openjiuwen' || !resolveNativeTrace) throw invalid();
            const scope = { ...context, principalId: archived.ownerPrincipalId ?? context.principalId };
            const resolved = await resolveNativeTrace(scope, archived.nativeTrace, isEnterpriseEvaluationAgent(native.agent), !!collaboration);
            if (resolved) return { ...resolved, artifacts: [delivery.result] };
            await delay(1_000, undefined, { signal: context.signal });
            continue;
          }
          if (archived.traceId !== traceId || typeof archived.receiptId !== 'string') throw invalid();
          const traceContext = { ...context, principalId: archived.ownerPrincipalId ?? 'device:' + target };
          const receipt = await observation.getReceipt(traceContext, archived.receiptId);
          if (receipt.state === 'failed') throw experimentError('EXPERIMENT_DEVICE_TRACE_FAILED', 'unavailable', '设备 Trace 归档失败。');
          if (receipt.state === 'indexed') {
            const bytes = await observation.getRaw(traceContext, archived.receiptId);
            const packet: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
            const output = checkTrace(packet, input, target);
            return { text: output, traceId, artifacts: [delivery.result] };
          }
        }
        await delay(200, undefined, { signal: context.signal });
      }
      throw experimentError('EXPERIMENT_DEVICE_TIMEOUT', 'unavailable', '等待设备执行或 Trace 索引超时。', true);
    },
  };

  return {
    executor,
    gateway: {
      async claim(context: WorkspaceContext, device: string, version = '1'): Promise<DeviceEvaluationCommand | null> {
        const command = await commands.claimNext(context, device, { type: deviceEvaluationKind, version });
        if (!command) return null;
        checkKind(command);
        return { ...command, input: await read<DeviceEvaluationInput>(context, command.payload) };
      },
      async acknowledge(context: WorkspaceContext, device: string, id: string, input: Ack & { attempt: number }) {
        return commands.acknowledge(context, device, id, input);
      },
      async complete(context: WorkspaceContext, device: string, result: DeviceEvaluationResult) {
        const { messageId, attempt } = result;
        const command = await commands.getCommand(context, device, messageId);
        checkKind(command);
        if (command.attempt !== attempt) throw stale();
        if (result.outcome === 'failed') return commands.complete(context, device, messageId, result);

        const before = await commands.getReceipt(context, device, messageId);
        if (before.state !== 'received' && before.state !== 'processed') {
          throw experimentError('DEVICE_COMMAND_NOT_RECEIVED', 'conflict', '设备尚未确认收到该命令，或命令已执行失败。');
        }
        const input = await read<DeviceEvaluationInput>(context, command.payload);
        if (input.collaboration && command.version !== teamDeviceEvaluationVersion) throw invalid();
        if ('nativeTrace' in result) {
          if (input.runtime?.platform !== 'openjiuwen' || command.version !== (input.collaboration ? teamDeviceEvaluationVersion : nativeDeviceEvaluationVersion) ||
              (input.collaboration && !result.nativeTrace.text.trim()) ||
              (isEnterpriseEvaluationAgent(input.runtime.agent) && !result.nativeTrace.requestId)) throw invalid();
          const ownerPrincipalId = await traceOwner?.(context, input.runId);
          const archived = await put(context, { nativeTrace: result.nativeTrace, ...(ownerPrincipalId && { ownerPrincipalId }) });
          return commands.complete(context, device, messageId, { messageId, attempt, outcome: 'processed', result: archived });
        }
        if (input.runtime?.platform === 'openjiuwen' && !input.collaboration) throw invalid();
        checkTrace(result.trace, input, device);
        const content = Buffer.from(JSON.stringify(result.trace));
        const prior = before.state === 'processed' && before.result ? await read<ArchivedDeviceTrace>(context, before.result) : undefined;
        const ownerPrincipalId = prior ? prior.ownerPrincipalId : await traceOwner?.(context, input.runId);
        const traceContext = { ...context, principalId: ownerPrincipalId ?? context.principalId };
        const receipt = await observation.acceptOtlp(traceContext, content, 'device-execution:' + messageId);
        const archived = await put(context, { receiptId: receipt.receiptId, traceId: input.traceId, ...(ownerPrincipalId && { ownerPrincipalId }) });
        return commands.complete(context, device, messageId, { messageId, attempt, outcome: 'processed', result: archived });
      },
    },
  };
}

import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { ExperimentDeviceSelection } from '../interfaces/experiment-service';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../foundation/common/shared-interfaces/artifact-ref';
import type { Delivery, DeviceCommandDeliveryService, DeviceCommandService } from '../../foundation/device-commands/device-command-service';
import type { Ack } from '../../foundation/device-protocol';
import { maximumTeamAnswerBytes, teamDeviceEvaluationVersion, isTeamCommand, harborHarness, harborPreparationTimeoutMs, deviceExecutionFailures, harborDeviceEvaluationVersion, isOpenCodeAgentId, isExecutionConversation, deviceEvaluationKind, isDeviceSkillExecution, isEnterpriseEvaluationAgent, isNativeEvaluationAgent, jiuwenNoExecutionNodeCode, maximumDeviceEvaluationResultBytes, maximumDeviceEvaluationTraceSpans,
  type DeviceSourceTrial, type DeviceEvaluationCommand, type DeviceEvaluationInput, type DeviceEvaluationResult, type NativeEvaluationTrace } from '../../foundation/device-protocol/evaluation-execution';
import type { ArtifactStore } from '../../foundation/storage';
import type { ObservationService, ObservationSpan } from '../../observation/interfaces/trace-service';
import { teamSessionId } from '../../observation/interfaces/observation-relationships-service';
import { experimentError, isTemporaryTraceError } from '../validation/experiment-input';
import type { ExperimentExecutor } from '../interfaces/experiment-service';

const invalid = () => experimentError('DEVICE_TRACE_INVALID', 'invalid-input', '设备提交的 Trace 与该执行命令不匹配。');
const resultConflict = () => experimentError('DEVICE_COMMAND_RESULT_CONFLICT', 'conflict', '命令已经记录了不同的执行结果。');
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
  const session = team ? teamSessionId(span) : a['agentteam.session.id'] ?? a['gen_ai.conversation.id'];
  if (!span.endTimeUnixNano || session !== reference.sessionId) return false;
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
    const { assetRef: asset, trial } = expected.collaboration;
    if (trial) {
      const entries = Object.entries(trial.skill.files).sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1);
      if (stringValue('evaluation.team.trial.member') !== trial.member ||
          stringValue('evaluation.team.trial.digest') !== 'sha256:' + createHash('sha256').update(JSON.stringify(entries)).digest('hex')) throw invalid();
    }
    const session = stringValue('gen_ai.conversation.id');
    if (!session || session !== stringValue('task.id') ||
        fields.some(field => field.key === 'agentteam.session.id' && stringValue('agentteam.session.id') !== session) ||
        !stringValue('openjiuwen.request.id') ||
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

function verifySource(input: DeviceEvaluationInput, source: DeviceSourceTrial | undefined, text: string) {
  if (!source || input.executionMode !== 'harbor' || !text.trim() ||
    Buffer.byteLength(JSON.stringify(source)) > 64 * 1024 || source.answerSha256 !== createHash('sha256').update(text).digest('hex')) throw invalid();
  const result = record(source.result);
  const config = record(result.config);
  const agent = record(config.agent);
  const options = record(agent.kwargs);
  const answer = list(source.manifest).map(record).filter(entry => entry.source === '/tmp/answer.txt');
  // Fixed devices resolve their configured OpenCode agent locally.
  const ref = input.runtime ?? { platform: 'opencode', agent: options.native_agent };
  if (ref.platform === 'opencode' && (typeof ref.agent !== 'string' || !isOpenCodeAgentId(ref.agent))) throw invalid();
  const harness = ref.platform !== 'openjiuwen' ? harborHarness[ref.platform]
    : isEnterpriseEvaluationAgent(ref.agent) ? harborHarness.enterprise : harborHarness.jiuwen;
  if (typeof result.id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(result.id) ||
    result.task_name !== 'task' || result.exception_info || result.verifier_result || !result.agent_execution ||
    record(config.environment).import_path !== 'insight_native:NativeEnvironment' || record(config.verifier).disable !== true ||
    agent.import_path !== harness || (input.model && agent.model_name !== input.model) ||
    (ref.platform === 'opencode' ? options.native_agent : options.device_agent) !== ref.agent ||
    answer.length !== 1 || answer[0].status !== 'ok' || answer[0].type !== 'file' ||
    answer[0].destination !== 'artifacts/tmp/answer.txt' || answer[0].service) throw invalid();
}

interface Options {
  resumeDispatched?: boolean;
  traceWaitMs?: number;
  clientId?: string;
  artifacts: ArtifactStore;
  commands: DeviceCommandService & DeviceCommandDeliveryService;
  observation: Pick<ObservationService, 'acceptOtlp' | 'getReceipt' | 'getRaw'>;
  validateTarget?: (context: WorkspaceContext, runId: string, selection: ExperimentDeviceSelection, requireSkillSnapshot: boolean, requireConversation: boolean, requireParallelSkill: boolean, collaboration?: DeviceEvaluationInput['collaboration']) => Promise<boolean>;
  traceOwner?: (context: WorkspaceContext, runId: string) => Promise<string | undefined>;
  traceUsername?: (owner: WorkspaceContext) => Promise<string | undefined>;
  isRunCancelled?: (context: WorkspaceContext, runId: string) => Promise<boolean>;
  resolveNativeTrace?: (context: WorkspaceContext, reference: NativeEvaluationTrace, enterprise: boolean, team: boolean) => Promise<{ traceId: string; text: string } | undefined>;
}

interface SourceArchive {
  sourceTrial?: DeviceSourceTrial;
  answer?: string;
  receivedAt?: number;
}

interface ArchivedDeviceTrace extends SourceArchive {
  receiptId: string;
  traceId: string;
  ownerPrincipalId?: string;
}

export function createDeviceEvaluation({ resumeDispatched, traceWaitMs = 120_000, clientId, artifacts, commands, observation,
  traceOwner, traceUsername, isRunCancelled, resolveNativeTrace, validateTarget }: Options) {
  if (!Number.isInteger(traceWaitMs) || traceWaitMs < 0 || traceWaitMs > 3_600_000) throw new Error('Invalid Trace deadline');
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

  // Compare the device payload, not the archive envelope containing the server's first receipt time.
  async function confirmTeamResult(context: WorkspaceContext, saved: Delivery, traceId: string, answer: string,
    result: Extract<DeviceEvaluationResult, { outcome: 'processed' }>) {
    if (saved.state !== 'processed' || !saved.result) throw resultConflict();
    const previous = await read<ArchivedDeviceTrace | (SourceArchive & { nativeTrace: NativeEvaluationTrace })>(context, saved.result);
    if (previous.answer !== undefined && previous.answer !== answer) throw resultConflict();
    if ('nativeTrace' in result) {
      if (!('nativeTrace' in previous) || !isDeepStrictEqual(previous.nativeTrace, result.nativeTrace)) throw resultConflict();
    } else {
      if (!('receiptId' in previous) || previous.traceId !== traceId || !previous.receiptId) throw resultConflict();
      // The observation receipt also covers legacy archives without a separate answer field.
      const owner = { ...context, principalId: previous.ownerPrincipalId ?? context.principalId };
      const receipt = await observation.getReceipt(owner, previous.receiptId);
      const digest = createHash('sha256').update(JSON.stringify(result.trace)).digest('hex');
      if (receipt.sha256 !== digest) throw resultConflict();
    }
    return saved;
  }

  function checkKind(command: { type: string; version: string }, receiptOnly = false) {
    if (command.type !== deviceEvaluationKind || (command.version !== harborDeviceEvaluationVersion && command.version !== teamDeviceEvaluationVersion &&
        !(receiptOnly && /^[1-4]$/.test(command.version)))) {
      throw experimentError('DEVICE_COMMAND_KIND_UNSUPPORTED', 'unsupported-operation', '当前设备入口只处理实验执行命令。');
    }
  }

  const executor: ExperimentExecutor = {
    key: clientId ? 'device' : 'registered-device',
    version: '1.0.0',
    requiresDeviceSelection: !clientId,
    async executeCase(context, { runId, caseId, prompt, timeoutMs, parallelCases, needsTrace = true, onAnswered, waitingForTrace, deviceSelection, skillExecution, conversation, collaboration }) {
      const target = clientId ?? deviceSelection?.clientId;
      const selectedAgent = deviceSelection && { platform: deviceSelection.platform, agent: deviceSelection.agent };
      const native = !clientId && isNativeEvaluationAgent(selectedAgent) ? selectedAgent : undefined;
      if (collaboration && (!isTeamCommand(collaboration) || native?.platform !== 'openjiuwen' ||
        !isEnterpriseEvaluationAgent(native.agent) || conversation || skillExecution)) throw invalid();
      if (conversation && (native?.platform !== 'opencode' || !isExecutionConversation(conversation) || conversation.turns[0].input !== prompt || skillExecution)) throw invalid();
      if (skillExecution && (!native || !isDeviceSkillExecution(skillExecution))) throw invalid();
      if (!target || deviceSelection && (deviceSelection.clientId !== target ||
          (!native && !(deviceSelection.platform === 'opencode' && deviceSelection.agent === 'opencode')))) {
        throw experimentError('EXPERIMENT_DEVICE_TARGET_UNAVAILABLE', 'invalid-input', '所选设备或 Agent 当前不可用于实验执行。');
      }
      const messageId = createHash('sha256').update(JSON.stringify([context.projectId, runId, caseId])).digest('hex');
      const traceId = messageId.slice(0, 32);
      const spanId = messageId.slice(32, 48);
      const model = deviceSelection?.model;
      // The command ID pins routing across reconnects, lease transfers and client upgrades.
      const previous = resumeDispatched && await commands.getReceipt(context, target, messageId).catch(error => {
        if (!(error instanceof ApplicationError) || error.definition.code !== 'DEVICE_COMMAND_NOT_FOUND') throw error;
      });
      const available = previous || !deviceSelection || !validateTarget ||
        await validateTarget(context, runId, deviceSelection, Boolean(skillExecution), Boolean(conversation), Boolean(skillExecution && parallelCases), collaboration);
      if (!available) throw experimentError('EXPERIMENT_DEVICE_TARGET_UNAVAILABLE', 'invalid-input', '所选设备或 Agent 当前不可用于实验执行。');
      const input: DeviceEvaluationInput = { runId, caseId, prompt, timeoutMs, traceId, spanId, ...(parallelCases && { parallelCases }), ...(model && { model }),
        ...(collaboration ? { collaboration } : { executionMode: 'harbor' as const, ...(onAnswered && { reportAnswerSaved: true }) }),
        ...(conversation && { conversation }), ...(native && { runtime: native }), ...(skillExecution && { skillExecution }) };
      if (!previous) {
        try {
          const payload = await put(context, input);
          await commands.enqueue(context, target, { messageId, correlationId: runId, payload, type: deviceEvaluationKind,
            version: collaboration ? teamDeviceEvaluationVersion : harborDeviceEvaluationVersion }, messageId);
        } catch (error) {
          context.signal?.throwIfAborted();
          if (!skillExecution?.skill) throw error;
          throw experimentError('EXPERIMENT_SKILL_DISPATCH_FAILED', 'upstream-failure',
            'Skill 下发失败，请检查设备连接和任务服务后重跑。', true, error);
        }
      }
      let deadline = performance.now() + timeoutMs + 150_000 + harborPreparationTimeoutMs;
      let awaitingTrace = false;
      while (performance.now() < deadline) {
        context.signal?.throwIfAborted();
        const delivery = await commands.getReceipt(context, target, messageId);
        if (onAnswered && (delivery.state === 'processed' || (delivery.state === 'received' && delivery.resultSaved))) {
          onAnswered();
          onAnswered = undefined;
        }
        if (delivery.state === 'failed') {
          const cause = { deviceCode: delivery.error.code, deviceErrorId: delivery.error.error_id };
          if (delivery.error.code === jiuwenNoExecutionNodeCode && native?.platform === 'openjiuwen' && isEnterpriseEvaluationAgent(native.agent)) {
            throw experimentError(jiuwenNoExecutionNodeCode, 'unavailable', '九问企业版暂无可用执行节点。', false, cause);
          }
          const code = delivery.error.code;
          const platform = native?.platform ?? 'opencode';
          if (Object.hasOwn(deviceExecutionFailures, code) &&
              ((platform === 'opencode' && skillExecution && code.startsWith('DEVICE_SKILL_')) ||
               code.startsWith('DEVICE_HARBOR_') || code === 'DEVICE_SKILL_NOT_VERIFIED' ||
               (platform === 'opencode' && code.startsWith('DEVICE_OPENCODE_')) ||
               (platform === 'openjiuwen' && code.startsWith('DEVICE_JIUWEN_')) ||
               (['opencode', 'openjiuwen'].includes(platform) && code.startsWith('DEVICE_MODEL_')))) {
            throw experimentError(code, 'upstream-failure', deviceExecutionFailures[code as keyof typeof deviceExecutionFailures], false, cause);
          }
          throw experimentError('EXPERIMENT_DEVICE_EXECUTION_FAILED', 'upstream-failure', '设备未能完成 Agent 执行。', false,
            cause);
        }
        if (delivery.state === 'processed') {
          if (needsTrace && !awaitingTrace) {
            await waitingForTrace?.();
            awaitingTrace = true;
          }
          if (!delivery.result) throw invalid();
          const archived = await read<ArchivedDeviceTrace | (SourceArchive & { nativeTrace: NativeEvaluationTrace; ownerPrincipalId?: string })>(context, delivery.result);
          const sourceTrial = archived.sourceTrial && delivery.result;
          const unavailable = () => ({ text: archived.answer!, artifacts: [delivery.result!], sourceTrial,
            ...(!('nativeTrace' in archived) && { traceId }), traceUnavailable: true });
          // Even after a lease transfer or a zero wait budget, use evidence already indexed.
          const teamAnswer = !!collaboration && !collaboration.trial && !!archived.answer;
          const traceDeadline = (sourceTrial || teamAnswer) && archived.answer && archived.receivedAt
            ? archived.receivedAt + traceWaitMs : undefined;
          const expired = () => traceDeadline !== undefined && Date.now() >= traceDeadline;
          if (traceDeadline !== undefined) {
            // The client finished collecting the team. Allow the configured indexing window
            // even after a slow queue or lease transfer, without restarting it on each poll.
            deadline = performance.now() + (traceDeadline - Date.now()) + 2000;
          }
          if ('nativeTrace' in archived) {
            if (native?.platform !== 'openjiuwen' || !resolveNativeTrace) throw invalid();
            const scope = { ...context, principalId: archived.ownerPrincipalId ?? context.principalId };
            const resolved = await resolveNativeTrace(scope, archived.nativeTrace, isEnterpriseEvaluationAgent(native.agent), !!collaboration)
              .catch(error => {
                // A temporary index outage must not discard a validated answer.
                context.signal?.throwIfAborted();
                if (teamAnswer && isTemporaryTraceError(error)) return;
                if (sourceTrial && error instanceof ApplicationError && error.definition.category === 'unavailable') return;
                throw error;
              });
            if (resolved) return { ...resolved, artifacts: [delivery.result], ...(sourceTrial && { sourceTrial, text: archived.answer! }) };
            if ((sourceTrial || teamAnswer) && (!needsTrace || expired())) return unavailable();
            await delay(1_000, undefined, { signal: context.signal });
            continue;
          }
          if (archived.traceId !== traceId || typeof archived.receiptId !== 'string') throw invalid();
          const traceContext = { ...context, principalId: archived.ownerPrincipalId ?? 'device:' + target };
          let bytes: Uint8Array | undefined;
          try {
            const receipt = await observation.getReceipt(traceContext, archived.receiptId);
            if (receipt.state === 'failed') {
              if (sourceTrial || teamAnswer) return unavailable();
              throw experimentError('EXPERIMENT_DEVICE_TRACE_FAILED', 'unavailable', '设备 Trace 归档失败。');
            }
            if (receipt.state === 'indexed') bytes = await observation.getRaw(traceContext, archived.receiptId);
          } catch (error) {
            context.signal?.throwIfAborted();
            // Only ordinary team results have a verified answer independent of this history read.
            if (!teamAnswer || !isTemporaryTraceError(error)) throw error;
          }
          if (bytes) {
            const packet: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
            const output = checkTrace(packet, input, target);
            if ((sourceTrial || teamAnswer) && output !== archived.answer) throw invalid();
            return { text: output, traceId, artifacts: [delivery.result], ...(sourceTrial && { sourceTrial }) };
          }
          if ((sourceTrial || teamAnswer) && (!needsTrace || expired())) return unavailable();
        }
        await delay(200, undefined, { signal: context.signal });
      }
      throw experimentError('EXPERIMENT_DEVICE_TIMEOUT', 'unavailable', '等待设备执行或 Trace 索引超时。', true);
    },
  };

  return {
    executor,
    async resolveSourceTrace(context: WorkspaceContext, source: ArtifactRef) {
      if (source.projectId !== context.projectId) throw invalid();
      const archived = await read<SourceArchive & { nativeTrace?: NativeEvaluationTrace; ownerPrincipalId?: string }>(context, source);
      const { nativeTrace, sourceTrial } = archived;
      if (!resolveNativeTrace || !nativeTrace || !sourceTrial) return;
      if (archived.ownerPrincipalId && archived.ownerPrincipalId !== context.principalId) throw invalid();
      const harness = record(record(record(sourceTrial.result).config).agent).import_path;
      if (harness !== harborHarness.enterprise && harness !== harborHarness.jiuwen) throw invalid();
      const resolved = await resolveNativeTrace(context, nativeTrace, harness === harborHarness.enterprise, false);
      return resolved?.traceId;
    },
    gateway: {
      async stops(context: WorkspaceContext, device: string, active: { messageId: string; attempt: number }) {
        if (!isRunCancelled) return [];
        const command = await commands.getCommand(context, device, active.messageId);
        checkKind(command, true);
        if (command.attempt !== active.attempt || (command.version !== harborDeviceEvaluationVersion && command.version !== teamDeviceEvaluationVersion)) return [];
        return await isRunCancelled(context, command.correlationId) ? [active] : [];
      },
      async claim(context: WorkspaceContext, device: string, version: string = harborDeviceEvaluationVersion): Promise<DeviceEvaluationCommand | null> {
        const command = await commands.claimNext(context, device, { type: deviceEvaluationKind, version });
        if (!command) return null;
        checkKind(command);
        if (command.version !== version) throw invalid();
        return { ...command, input: await read<DeviceEvaluationInput>(context, command.payload) };
      },
      async acknowledge(context: WorkspaceContext, device: string, id: string, input: Ack & { attempt: number }) {
        return commands.acknowledge(context, device, id, input);
      },
      async answerSaved(context: WorkspaceContext, device: string, id: string, attempt: number, progress: unknown) {
        if (progress !== 'answer_saved') throw invalid();
        const command = await commands.getCommand(context, device, id);
        checkKind(command);
        if (command.version !== harborDeviceEvaluationVersion) throw invalid();
        return commands.acknowledge(context, device, id, {
          messageId: id, receivedDigest: command.payload.digest, attempt, resultSaved: true,
        });
      },
      async complete(context: WorkspaceContext, device: string, result: DeviceEvaluationResult) {
        const { messageId, attempt } = result;
        const command = await commands.getCommand(context, device, messageId);
        checkKind(command, true);
        if (command.attempt !== attempt) throw stale();
        if (result.outcome === 'failed') return commands.complete(context, device, messageId, result);

        const before = await commands.getReceipt(context, device, messageId);
        if (before.state !== 'received' && before.state !== 'processed') {
          throw experimentError('DEVICE_COMMAND_NOT_RECEIVED', 'conflict', '设备尚未确认收到该命令，或命令已执行失败。');
        }
        const input = await read<DeviceEvaluationInput>(context, command.payload);
        if ((command.version === teamDeviceEvaluationVersion) !== (input.collaboration !== undefined)) throw invalid();
        if ((command.version === harborDeviceEvaluationVersion) !== (input.executionMode === 'harbor')) throw invalid();
        if ('nativeTrace' in result && (input.collaboration?.trial || (!input.collaboration && result.nativeTrace.teamEvidence))) throw invalid();
        if ('nativeTrace' in result) {
          const evidence = result.nativeTrace.skillEvidence;
          const snapshot = input.skillExecution?.skill;
          if (snapshot ? !evidence || evidence.name !== snapshot.name || evidence.version !== snapshot.version ||
              evidence.contentSha256 !== createHash('sha256').update(snapshot.files['SKILL.md']).digest('hex')
            : evidence !== snapshot) throw invalid();
        } else if (input.runtime?.platform === 'openjiuwen' && input.skillExecution) throw invalid();
        const answer = 'nativeTrace' in result ? result.nativeTrace.text : checkTrace(result.trace, input, device);
        if (input.collaboration && Buffer.byteLength(JSON.stringify(answer)) > maximumTeamAnswerBytes) throw invalid();
        if (command.version === harborDeviceEvaluationVersion) verifySource(input, result.sourceTrial, answer);
        else if (result.sourceTrial) throw invalid();
        const team = input.collaboration && !input.collaboration.trial;
        if (team && before.state === 'processed') return confirmTeamResult(context, before, input.traceId, answer, result);
        const finish = async (artifact: ArtifactRef) => {
          try {
            return await commands.complete(context, device, messageId, { messageId, attempt, outcome: 'processed', result: artifact });
          } catch (error) {
            // A second API instance can finish the same command between getReceipt and complete.
            if (!team || !(error instanceof ApplicationError) || error.definition.code !== 'DEVICE_COMMAND_RESULT_CONFLICT') throw error;
            const saved = await commands.getReceipt(context, device, messageId);
            return confirmTeamResult(context, saved, input.traceId, answer, result);
          }
        };
        const archive = result.sourceTrial ? { sourceTrial: result.sourceTrial, answer, receivedAt: Date.now() } :
          team ? { answer, receivedAt: Date.now() } : undefined;
        if (before.state === 'processed' && before.result && archive?.sourceTrial) {
          const previous = await read<SourceArchive>(context, before.result);
          if (previous.sourceTrial?.result.id !== archive.sourceTrial.result.id || previous.answer !== answer) throw invalid();
          return before;
        }
        if ('nativeTrace' in result) {
          if (input.runtime?.platform !== 'openjiuwen' || command.version !== '2' && command.version !== harborDeviceEvaluationVersion && command.version !== teamDeviceEvaluationVersion ||
              (input.collaboration && !result.nativeTrace.text.trim()) ||
              (isEnterpriseEvaluationAgent(input.runtime.agent) && !result.nativeTrace.requestId)) throw invalid();
          const ownerPrincipalId = await traceOwner?.(context, input.runId);
          const archived = await put(context, { ...archive, nativeTrace: result.nativeTrace, ...(ownerPrincipalId && { ownerPrincipalId }) });
          return finish(archived);
        }
        if (input.runtime?.platform === 'openjiuwen' && !input.collaboration) throw invalid();
        const content = Buffer.from(JSON.stringify(result.trace));
        const prior = before.state === 'processed' && before.result ? await read<ArchivedDeviceTrace>(context, before.result) : undefined;
        const ownerPrincipalId = prior ? prior.ownerPrincipalId : await traceOwner?.(context, input.runId);
        const traceContext = { ...context, principalId: ownerPrincipalId ?? context.principalId };
        const captureUsername = ownerPrincipalId ? await traceUsername?.(traceContext) : undefined;
        const receipt = await observation.acceptOtlp(traceContext, content, 'device-execution:' + messageId, undefined,
          captureUsername ? { captureUsername } : undefined);
        const archived = await put(context, { ...archive, receiptId: receipt.receiptId, traceId: input.traceId, ...(ownerPrincipalId && { ownerPrincipalId }) });
        return finish(archived);
      },
    },
  };
}

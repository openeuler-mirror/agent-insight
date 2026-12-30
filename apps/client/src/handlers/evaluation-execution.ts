import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import {
  teamDeviceEvaluationVersion, isTeamCommand, isEnterpriseEvaluationAgent,
  harborDeviceEvaluationVersion, type EvaluationCapabilities, supportsDeviceSkill, isExecutionConversation, deviceEvaluationKind, isDeviceSkillExecution, isNativeEvaluationAgent, maximumTeamAnswerBytes, maximumDeviceEvaluationResultBytes, maximumDeviceEvaluationTraceSpans,
  type DeviceSourceTrial, type DeviceEvaluationCommand, type DeviceEvaluationInput, type DeviceEvaluationResult, type NativeEvaluationTrace,
} from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { encodeOpenCodeRun } from '../../../../extensions/observation/agent-runtimes/opencode/otlp';
import type { DeviceCommandHandler } from '../bootstrap/device-command-worker';
import type { DeviceSocketCommand } from '../../../../packages/core/foundation/device-protocol/schemas/socket';
import { deviceIdPattern as idPattern } from '../communication/device-request';

const maximumJsonOutputBytes = 512 * 1024;

type EvaluationTrace = ReturnType<typeof encodeOpenCodeRun>;
interface EvaluationRuntime {
  execute(input: DeviceEvaluationInput, signal?: AbortSignal): Promise<({ text: string; trace: EvaluationTrace } | { nativeTrace: NativeEvaluationTrace; teamTrace?: EvaluationTrace }) & { sourceTrial?: DeviceSourceTrial }>;
}

function validateEvaluationCommand(value: DeviceSocketCommand, capabilities: EvaluationCapabilities | typeof teamDeviceEvaluationVersion): DeviceEvaluationCommand {
  const command = value as DeviceEvaluationCommand;
  const input = command?.input;
  const team = capabilities === teamDeviceEvaluationVersion;
  const multi = input?.conversation !== undefined;
  const skill = input?.skillExecution !== undefined;
  if (!input || command.type !== deviceEvaluationKind || command.version !== (team ? teamDeviceEvaluationVersion : harborDeviceEvaluationVersion) ||
      (team ? input.executionMode !== undefined || !isTeamCommand(input.collaboration) ||
        input.runtime?.platform !== 'openjiuwen' || !isEnterpriseEvaluationAgent(input.runtime.agent) ||
        input.reportAnswerSaved !== undefined : input.executionMode !== 'harbor' || input.collaboration !== undefined) || (multi && skill) ||
      (input.runtime !== undefined && !isNativeEvaluationAgent(input.runtime)) ||
      (multi && (team || !capabilities.multiTurn || input.runtime?.platform !== 'opencode' ||
        !isExecutionConversation(input.conversation) || input.conversation.turns[0].input !== input.prompt)) ||
      (skill && (team || !supportsDeviceSkill(capabilities, input.runtime?.platform) || !isDeviceSkillExecution(input.skillExecution))) ||
      typeof input.runId !== 'string' || !idPattern.test(input.runId) || command.correlationId !== input.runId ||
      typeof input.caseId !== 'string' || !input.caseId || input.caseId.length > 128 ||
      typeof input.traceId !== 'string' || !/^[a-f0-9]{32}$/.test(input.traceId) || /^0+$/.test(input.traceId) ||
      typeof input.spanId !== 'string' || !/^[a-f0-9]{16}$/.test(input.spanId) || /^0+$/.test(input.spanId) ||
      typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.includes('\0') ||
      Buffer.byteLength(input.prompt) > 24 * 1024 || !Number.isSafeInteger(input.timeoutMs) ||
      (input.reportAnswerSaved !== undefined && input.reportAnswerSaved !== true) ||
      (input.parallelCases !== undefined && input.parallelCases !== true) ||
      input.timeoutMs < 1 || input.timeoutMs > (skill ? 300_000 : 3_600_000) ||
      (input.model !== undefined && (typeof input.model !== 'string' || input.model.length > 256 ||
        !(input.runtime?.platform === 'openjiuwen' ? /^[^\x00-\x1f\x7f]+$/ : /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.:/-]+$/).test(input.model)))) {
    throw new Error('DEVICE_COMMAND_INVALID');
  }
  return command;
}

const traceTooLarge = () => new ApplicationError({ code: 'DEVICE_EVALUATION_TRACE_TOO_LARGE', category: 'payload-too-large',
  safeMessage: '设备执行 Trace 超出回传大小限制。', retryable: false });

function deviceTrace(trace: EvaluationTrace, input: DeviceEvaluationInput, clientId: string, text: string): EvaluationTrace {
  const spans = trace.resourceSpans.flatMap(resource => resource.scopeSpans.flatMap(scope => scope.spans));
  if (spans.length > maximumDeviceEvaluationTraceSpans) throw traceTooLarge();
  const roots = spans.filter(span => !span.parentSpanId);
  if (roots.length !== 1) {
    throw new ApplicationError({ code: 'DEVICE_EVALUATION_TRACE_INVALID', category: 'invalid-content',
      safeMessage: '设备采集结果没有唯一的根 Span。', retryable: false });
  }
  const rootId = roots[0].spanId;
  const fields = new Map([
    ['output', text], ['evaluation.run_id', input.runId], ['evaluation.case_id', input.caseId], ['device.id', clientId],
  ]);
  if (input.model) fields.set('gen_ai.request.model', input.model);
  const rootAttributes = roots[0].attributes.filter(attribute => !fields.has(attribute.key))
    .concat([...fields].map(([key, stringValue]) => ({ key, value: { stringValue } })));
  return { resourceSpans: trace.resourceSpans.map(resource => ({ ...resource,
    scopeSpans: resource.scopeSpans.map(scope => ({ ...scope, spans: scope.spans.map(span => ({ ...span,
      traceId: input.traceId,
      ...(span.spanId === rootId ? { spanId: input.spanId, attributes: rootAttributes } : {}),
      ...(span.parentSpanId === rootId ? { parentSpanId: input.spanId } : {}),
    })) })),
  })) };
}

export function createEvaluationHandler(runtime: EvaluationRuntime, identity: { clientId: string }) {
  return async (command: DeviceEvaluationCommand, signal?: AbortSignal): Promise<DeviceEvaluationResult> => {
    const { input, messageId, attempt } = command;
    const requestId = randomUUID();
    try {
      const execution = await runtime.execute(input, signal);
      if (input.collaboration ? execution.sourceTrial || !('nativeTrace' in execution) :
        !execution.sourceTrial || ('nativeTrace' in execution && execution.teamTrace)) throw new Error('Invalid evaluation result');
      const archive = execution.sourceTrial ? { sourceTrial: execution.sourceTrial } : {};
      if (input.collaboration && 'nativeTrace' in execution && Buffer.byteLength(JSON.stringify(execution.nativeTrace.text)) > maximumTeamAnswerBytes) {
        throw new ApplicationError({ code: 'DEVICE_JIUWEN_OUTPUT_TOO_LARGE', category: 'payload-too-large',
          safeMessage: '集群交付超过 512 KiB，无法完整回传。请缩小单个用例的输出。', retryable: false });
      }
      if ('nativeTrace' in execution && !execution.teamTrace) {
        const result = { messageId, attempt, outcome: 'processed' as const, nativeTrace: execution.nativeTrace, ...archive };
        if (Buffer.byteLength(JSON.stringify(result)) > maximumDeviceEvaluationResultBytes) throw traceTooLarge();
        return result;
      }
      const { text, trace } = 'nativeTrace' in execution ?
        { text: execution.nativeTrace.text, trace: execution.teamTrace! } : execution;
      if (!text.trim() || Buffer.byteLength(JSON.stringify(text)) > maximumJsonOutputBytes) {
        throw new ApplicationError({ code: 'DEVICE_EVALUATION_OUTPUT_INVALID', category: 'invalid-content',
          safeMessage: '设备执行结果为空或超出大小限制。', retryable: false });
      }
      try {
        const result = { messageId, attempt, outcome: 'processed' as const, ...archive, trace: deviceTrace(trace, input, identity.clientId, text) };
        if (Buffer.byteLength(JSON.stringify(result)) > maximumDeviceEvaluationResultBytes) throw traceTooLarge();
        return result;
      } catch (error) {
        if (!input.collaboration || input.collaboration.trial || !('nativeTrace' in execution) ||
            !(error instanceof ApplicationError) || error.definition.code !== 'DEVICE_EVALUATION_TRACE_TOO_LARGE') throw error;
        return { messageId, attempt, outcome: 'processed', nativeTrace: { ...execution.nativeTrace, teamEvidence: 'unavailable' } };
      }
    } catch (error) {
      signal?.throwIfAborted();
      const definition = error instanceof ApplicationError ? error.definition : undefined;
      return { messageId, attempt, outcome: 'failed', error: {
        code: definition?.code ?? 'DEVICE_EVALUATION_FAILED',
        message: definition?.safeMessage ?? '设备无法完成该评测用例。',
        error_id: randomUUID(), request_id: requestId, retryable: definition?.retryable ?? false,
      } };
    }
  };
}

export function failedEvaluationCommand(command: Pick<DeviceEvaluationCommand, 'messageId' | 'attempt'>, code: string, message: string): DeviceEvaluationResult {
  return { messageId: command.messageId, attempt: command.attempt, outcome: 'failed', error: {
    code, message, error_id: randomUUID(), request_id: randomUUID(), retryable: false,
  } };
}

export function createEvaluationCommandHandler(runtime: EvaluationRuntime, identity: { clientId: string }, capabilities: EvaluationCapabilities | typeof teamDeviceEvaluationVersion): DeviceCommandHandler {
  const execute = createEvaluationHandler(runtime, identity);
  return {
    capability: capabilities === teamDeviceEvaluationVersion ? { type: deviceEvaluationKind, version: teamDeviceEvaluationVersion } :
      { type: deviceEvaluationKind, version: harborDeviceEvaluationVersion, inventory: { ...capabilities, parallelSkillCases: true } },
    async execute(command, signal) {
      let validated: DeviceEvaluationCommand;
      try { validated = validateEvaluationCommand(command, capabilities); } catch {
        return failedEvaluationCommand(command, 'DEVICE_COMMAND_INVALID', '设备收到无效的评测任务。');
      }
      return execute(validated, signal);
    },
    interrupted: command => failedEvaluationCommand(command, 'DEVICE_EVALUATION_INTERRUPTED', '设备执行中断，无法确认工具调用的结果。'),
    cancelled: command => failedEvaluationCommand(command, 'DEVICE_EVALUATION_CANCELLED', '平台已取消该设备评测任务。'),
    rebind: (command, result) => ({ ...(result as DeviceEvaluationResult), attempt: command.attempt }),
    rejected: (command, result, error) => (result as DeviceEvaluationResult).outcome === 'processed'
      ? failedEvaluationCommand(command, error.code, '平台拒绝了设备提交的 Trace。') : undefined,
  };
}

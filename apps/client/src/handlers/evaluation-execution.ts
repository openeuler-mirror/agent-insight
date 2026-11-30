import { randomUUID } from 'node:crypto';
import type { AgentRuntimeProvider } from '../../../../packages/core/foundation/agent-runtime';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import type { DeviceEvaluationCommand, DeviceEvaluationResult } from '../../../../packages/core/foundation/device-protocol/evaluation-execution';

const maximumJsonOutputBytes = 512 * 1024;

export function createEvaluationHandler(runtime: AgentRuntimeProvider, identity: { projectId: string; clientId: string }) {
  return async (command: DeviceEvaluationCommand, signal?: AbortSignal): Promise<DeviceEvaluationResult> => {
    const { input, messageId, attempt } = command;
    const requestId = randomUUID();
    const started = BigInt(Date.now()) * 1_000_000n;
    const monotonicStart = process.hrtime.bigint();
    try {
      const { text } = await runtime.run({
        projectId: identity.projectId, principalId: identity.clientId, requestId, signal,
      }, { agentKey: runtime.key, prompt: input.prompt, timeoutMs: input.timeoutMs, model: input.model });
      if (!text.trim() || Buffer.byteLength(JSON.stringify(text)) > maximumJsonOutputBytes) {
        throw new ApplicationError({
          code: 'DEVICE_EVALUATION_OUTPUT_INVALID', category: 'invalid-content',
          safeMessage: '设备执行结果为空或超出大小限制。', retryable: false,
        });
      }
      const ended = started + (process.hrtime.bigint() - monotonicStart);
      return { messageId, attempt, outcome: 'processed', trace: { resourceSpans: [{
        resource: { attributes: [
          { key: 'service.name', value: { stringValue: 'agent-insight-device' } },
        ] },
        scopeSpans: [{
          scope: { name: 'agent-insight.device.evaluation' },
          spans: [{
            name: 'OpenCode: case execution', traceId: input.traceId, spanId: input.spanId,
            startTimeUnixNano: started.toString(), endTimeUnixNano: ended.toString(),
            attributes: [
              { key: 'output', value: { stringValue: text } },
              { key: 'evaluation.run_id', value: { stringValue: input.runId } },
              { key: 'evaluation.case_id', value: { stringValue: input.caseId } },
              { key: 'device.id', value: { stringValue: identity.clientId } },
              ...(input.model ? [{ key: 'gen_ai.request.model', value: { stringValue: input.model } }] : []),
            ],
          }],
        }],
      }] } };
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

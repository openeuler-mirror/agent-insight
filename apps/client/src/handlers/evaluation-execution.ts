import { randomUUID } from 'node:crypto';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import {
  maximumDeviceEvaluationResultBytes, maximumDeviceEvaluationTraceSpans,
  type DeviceEvaluationCommand, type DeviceEvaluationInput, type DeviceEvaluationResult,
} from '../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { encodeOpenCodeRun } from '../../../../extensions/observation/agent-runtimes/opencode/otlp';

const maximumJsonOutputBytes = 512 * 1024;

type EvaluationTrace = ReturnType<typeof encodeOpenCodeRun>;
interface EvaluationRuntime {
  execute(input: DeviceEvaluationInput, signal?: AbortSignal): Promise<{ text: string; trace: EvaluationTrace }>;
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
      const { text, trace } = await runtime.execute(input, signal);
      if (!text.trim() || Buffer.byteLength(JSON.stringify(text)) > maximumJsonOutputBytes) {
        throw new ApplicationError({ code: 'DEVICE_EVALUATION_OUTPUT_INVALID', category: 'invalid-content',
          safeMessage: '设备执行结果为空或超出大小限制。', retryable: false });
      }
      const result = { messageId, attempt, outcome: 'processed' as const, trace: deviceTrace(trace, input, identity.clientId, text) };
      if (Buffer.byteLength(JSON.stringify(result)) > maximumDeviceEvaluationResultBytes) throw traceTooLarge();
      return result;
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

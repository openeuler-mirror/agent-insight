import { randomBytes } from 'node:crypto';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { NormalizedTraceIntake } from '../../observation/interfaces/trace-service';
import type { CustomExperimentEvaluators } from '../interfaces/internal/trajectory-custom-evaluators';

const nanos = (milliseconds: number) => (BigInt(milliseconds) * 1_000_000n).toString();

export function createEvaluatorTraceRecorder(observation: NormalizedTraceIntake, reporter: ErrorReporter, instanceId: string):
  NonNullable<CustomExperimentEvaluators['recordTrace']> {
  return async (context, { evaluator, agentName = evaluator.name, input, output, steps }) => {
    const first = steps[0];
    const last = steps.at(-1);
    if (!first || !last) return;
    context.signal?.throwIfAborted();
    const traceId = randomBytes(16).toString('hex');
    const spanId = randomBytes(8).toString('hex');
    try {
      await observation.acceptSpans(context, [{
        traceId, spanId, name: evaluator.name, startTimeUnixNano: nanos(first.startedAt), endTimeUnixNano: nanos(last.endedAt),
        attributes: { 'agent.name': agentName, 'agent.framework': 'evaluator', 'evaluation.evaluator.id': evaluator.id,
          'evaluation.evaluator.name': evaluator.name,
          'evaluation.evaluator.version': evaluator.version, input: input.slice(0, 4_000), output: output.slice(0, 8_000) },
      }, ...steps.map(step => ({
        traceId, parentSpanId: spanId, spanId: randomBytes(8).toString('hex'), name: step.name,
        startTimeUnixNano: nanos(step.startedAt), endTimeUnixNano: nanos(step.endedAt),
        attributes: { 'agent.name': agentName, kind: step.kind,
          'gen_ai.operation.name': step.kind === 'llm' ? 'chat' : 'execute_tool' },
      }))]);
      return traceId;
    } catch (error) {
      context.signal?.throwIfAborted();
      reporter.capture(error, { requestId: context.requestId, module: 'evaluation', instanceId });
    }
  };
}

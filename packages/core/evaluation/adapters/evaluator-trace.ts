import { randomBytes } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { NormalizedTraceIntake, OtlpTraceIntake } from '../../observation/interfaces/trace-service';
import type { BuiltinJudgeCall } from '../interfaces/evaluator-judge';
import type { CustomExperimentEvaluators } from '../interfaces/internal/trajectory-custom-evaluators';

const nanos = (milliseconds: number) => (BigInt(milliseconds) * 1_000_000n).toString();

function judgeAttributes({ stage, system, user, output, usage }: BuiltinJudgeCall) {
  return {
    ...(stage && { 'evaluation.judge.stage': stage }),
    'gen_ai.input.messages': JSON.stringify([{ role: 'system', content: system }, { role: 'user', content: user }]),
    ...(output && { 'gen_ai.output.messages': JSON.stringify([{ role: 'assistant', content: output }]) }),
    ...(usage?.model && { 'gen_ai.request.model': usage.model }),
    ...(usage?.inputTokens !== undefined && { 'gen_ai.usage.input_tokens': usage.inputTokens }),
    ...(usage?.outputTokens !== undefined && { 'gen_ai.usage.output_tokens': usage.outputTokens }),
    ...(usage?.totalTokens !== undefined && { 'gen_ai.usage.total_tokens': usage.totalTokens }),
    ...(usage?.finishReason && { 'gen_ai.response.finish_reason': usage.finishReason }),
    ...((!output?.trim() || usage && usage.result !== 'completed') && { 'otel.status_code': 'ERROR' }),
  };
}

export function createEvaluatorTraceRecorder(observation: NormalizedTraceIntake & Partial<OtlpTraceIntake>, reporter: ErrorReporter, instanceId: string,
  traceUsername?: (owner: WorkspaceContext) => Promise<string | undefined>):
  NonNullable<CustomExperimentEvaluators['recordTrace']> {
  return async (context, { evaluator, agentName = evaluator.name, input, output, steps, caseId, gradingTrialId, timing, otlp }) => {
    const startedAt = timing?.startedAt ?? steps[0]?.startedAt;
    const endedAt = timing?.endedAt ?? steps.at(-1)?.endedAt;
    if (startedAt === undefined || endedAt === undefined) return;
    context.signal?.throwIfAborted();
    const traceId = randomBytes(16).toString('hex');
    const spanId = randomBytes(8).toString('hex');
    try {
      const captureUsername = await traceUsername?.(context);
      if (otlp) {
        if (!observation.acceptOtlpExport) throw new Error('OTLP intake unavailable');
        const accepted = await observation.acceptOtlpExport(context, otlp, undefined, undefined,
          captureUsername ? { captureUsername } : undefined);
        return accepted?.traceIds[0];
      }
      await observation.acceptSpans(context, [{
        traceId, spanId, name: evaluator.name, startTimeUnixNano: nanos(startedAt), endTimeUnixNano: nanos(endedAt),
        attributes: { 'agent.name': agentName, 'agent.framework': 'evaluator', 'evaluation.evaluator.id': evaluator.id,
          'evaluation.evaluator.name': evaluator.name,
          ...(caseId && { 'evaluation.case.id': caseId }),
          ...(gradingTrialId && { 'evaluation.grading_trial.id': gradingTrialId }),
          'evaluation.evaluator.version': evaluator.version, input: input.slice(0, 4_000), output: output.slice(0, 8_000) },
      }, ...steps.map(step => ({
        traceId, parentSpanId: spanId, spanId: randomBytes(8).toString('hex'), name: step.name,
        startTimeUnixNano: nanos(step.startedAt), endTimeUnixNano: nanos(step.endedAt),
        attributes: { 'agent.name': agentName, kind: step.kind,
          ...(step.judge && judgeAttributes(step.judge)),
          'gen_ai.operation.name': step.kind === 'llm' ? 'chat' : 'execute_tool' },
      }))], undefined, captureUsername ? { captureUsername } : undefined);
      return traceId;
    } catch (error) {
      context.signal?.throwIfAborted();
      reporter.capture(error, { requestId: context.requestId, module: 'evaluation', instanceId });
    }
  };
}

import type { DatasetReferencePointCache, Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asEvaluatorResult, evidenceText, type BuiltinEvaluatorJudge } from '../judge';
import { primarySkill, readObservedSkills, type ReadEvaluatedSkill } from '../skill-evidence';
import { readPinnedSpans } from '../trace-evidence';
import { trajectoryContext } from '../trajectory-judges/context';
import { formatTraceForLLM, summarizeTrace } from '../trajectory-judges/trace-summarizer';
import { gradeTaskCompletion } from './grading';

export function createTaskCompletionEvaluator(judge: BuiltinEvaluatorJudge, readSkill?: ReadEvaluatedSkill, cache?: DatasetReferencePointCache, fallback?: BuiltinEvaluatorJudge): Evaluator {
  const evaluator = { key: 'preset-agent-task-completion', version: '1.0.0' };
  return {
    ...evaluator, required: ['output', 'reference'], readsOptionalTrajectory: true,
    async evaluate(context, input, reader) {
      const output = evidenceText(input.output);
      const reference = evidenceText(input.reference);
      if ((!reference.trim() && !input.allowMissingReference) || !input.taskInput?.trim() || !output.trim()) {
        return asEvaluatorResult(evaluator, input.caseId, { summary: '缺少任务输入、实际输出或参考答案，无法评估任务完成度。' });
      }
      const spans = await readPinnedSpans(context, input, reader);
      const skills = input.frozenSkills ?? await readObservedSkills(context, spans, readSkill, false);
      const { interactions } = trajectoryContext(input, spans);
      const datasetId = input.referenceDatasetId;
      const points = input.referencePoints ?? (datasetId && cache ? await cache.read(context, datasetId, input.caseId, reference) : undefined);
      const useFallback = fallback && !input.retry;
      const result = await gradeTaskCompletion(request => judge(context,
        request.sessionTitle === 'exp-judge-preset-agent-task-completion'
          ? { ...request, directOnly: true, ...(!input.retry && { timeoutMs: 180_000 }) }
          : request), {
        signal: context.signal, caseInput: input.taskInput, expectedOutput: reference, actualOutput: output,
        traceSummaryText: spans.length ? formatTraceForLLM(summarizeTrace(interactions, { maxSteps: 80, maxTextLen: 400 })) : undefined,
        skillAttributionMode: primarySkill(spans) ? 'skill-aware' : 'no-skill', skillContext: { invokedSkills: [...skills] },
      }, points, datasetId && cache ? extracted => cache.record(context, datasetId, input.caseId, reference, extracted) : undefined,
        useFallback ? request => fallback(context, request) : undefined);
      return { ...asEvaluatorResult(evaluator, input.caseId, result), rawAnalysis: result.rawAnalysis };
    },
  };
}

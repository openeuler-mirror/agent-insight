import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import { asEvaluatorResult, evidenceText, type BuiltinEvaluatorJudge, type BuiltinEvaluatorSearch, type PresetJudge } from '../judge';
import type { EvaluatorOutput } from '../preset-output';
import { readPinnedSpans } from '../trace-evidence';
import { gatherWebSearchEvidence, type ResultJudgeContext } from './context';
import { CONTENT_PRESET_IDS, runContentPreset } from './content-preset-evaluators';
import { CREATIVITY_PRESET_IDS, runCreativityPreset } from './creativity-preset-evaluators';
import { DEPTH_PRESET_ID, runDepthPreset } from './depth-preset-evaluators';
import { FLUENCY_PRESET_IDS, runFluencyPreset } from './fluency-preset-evaluators';
import { HALLUCINATION_PRESET_IDS, runHallucinationPreset } from './hallucination-preset-evaluators';
import { RESULT_PRESET_IDS, runResultPreset } from './result-preset-evaluators';
import { RIGOR_PRESET_ID, runRigorPreset } from './rigor-preset-evaluators';
import { SAFETY_PRESET_IDS, runSafetyPreset } from './safety-preset-evaluators';
import { SIMILARITY_PRESET_IDS, runSimilarityPreset } from './similarity-preset-evaluators';
import { TASK_COMPLETION_NO_REF_PRESET_ID, runTaskCompletionNoRefPreset } from './task-completion-preset-evaluators';
import { TEXT_AI_FLAVOR_PRESET_ID, runTextAiFlavorPreset } from './text-ai-flavor-preset-evaluator';
import { TEXT_CONCISENESS_PRESET_ID, runTextConcisenessPreset } from './text-conciseness-preset-evaluator';
import { TEXT_FORMAT_PRESET_ID, runTextFormatPreset } from './text-format-preset-evaluator';
import { TEXT_LANGUAGE_CONSISTENCY_PRESET_ID, runTextLanguageConsistencyPreset } from './text-language-consistency-preset-evaluator';

type RunJudge = (judge: PresetJudge, evidence: ResultJudgeContext, matching?: unknown) => Promise<EvaluatorOutput>;
type JudgeDefinition = { key: string; run: RunJudge };

function family<Key extends string>(keys: readonly Key[],
  run: (key: Key, judge: PresetJudge, evidence: ResultJudgeContext, matching?: unknown) => Promise<EvaluatorOutput>): JudgeDefinition[] {
  return keys.map(key => ({ key, run: (judge, evidence, matching) => run(key, judge, evidence, matching) }));
}

const definitions: readonly JudgeDefinition[] = [
  ...family(RESULT_PRESET_IDS, runResultPreset),
  ...family(CONTENT_PRESET_IDS, runContentPreset),
  ...family(CREATIVITY_PRESET_IDS, runCreativityPreset),
  { key: TEXT_AI_FLAVOR_PRESET_ID, run: runTextAiFlavorPreset },
  { key: TEXT_FORMAT_PRESET_ID, run: runTextFormatPreset },
  { key: TEXT_LANGUAGE_CONSISTENCY_PRESET_ID, run: runTextLanguageConsistencyPreset },
  { key: TEXT_CONCISENESS_PRESET_ID, run: runTextConcisenessPreset },
  ...family(FLUENCY_PRESET_IDS, runFluencyPreset),
  ...family(HALLUCINATION_PRESET_IDS, runHallucinationPreset),
  ...family(SAFETY_PRESET_IDS, runSafetyPreset),
  { key: DEPTH_PRESET_ID, run: runDepthPreset },
  { key: RIGOR_PRESET_ID, run: runRigorPreset },
  { key: TASK_COMPLETION_NO_REF_PRESET_ID, run: runTaskCompletionNoRefPreset },
  ...family(SIMILARITY_PRESET_IDS, runSimilarityPreset),
];

const referenceRequired = new Set(['preset-result-accuracy', ...SIMILARITY_PRESET_IDS]);
const traceReaders = new Set(['preset-result-faithfulness', 'preset-result-instruction', ...HALLUCINATION_PRESET_IDS]);

export function createResultJudgeEvaluators(judge: BuiltinEvaluatorJudge, search?: BuiltinEvaluatorSearch): readonly Evaluator[] {
  return definitions.map(({ key, run }): Evaluator => {
    const evaluator = { key, version: '1.0.0' };
    const needsReference = referenceRequired.has(key);
    return {
      ...evaluator, readsOptionalTrajectory: traceReaders.has(key), required: needsReference ? ['output', 'reference'] : ['output'],
      async evaluate(context, input, reader) {
        const reference = evidenceText(input.reference).trim() || null;
        if (input.output == null || (needsReference && reference === null)) {
          const summary = input.output == null ? '缺少待评分输出。' : '缺少参考答案。';
          return asEvaluatorResult(evaluator, input.caseId, { summary });
        }
        const evaluated = await run(request => judge(context, request), {
          caseInput: evidenceText(input.taskInput),
          actualOutput: evidenceText(input.output),
          referenceOutput: reference,
          interactions: traceReaders.has(key) ? await readPinnedSpans(context, input, reader) : [],
          searchEvidence: search === undefined ? undefined
            : (question, answer) => gatherWebSearchEvidence(context, search, question, answer),
        }, input.matching);
        return asEvaluatorResult(evaluator, input.caseId, evaluated);
      },
    };
  });
}

import type { Evaluator } from '../../../../packages/core/evaluation/interfaces/evaluation-service';
import type { CallContext } from '../../../../packages/core/foundation/common/context/call-context';
import { asEvaluatorResult, type BuiltinEvaluatorJudge, type PresetJudge } from '../judge';
import type { EvaluatorOutput } from '../preset-output';
import { firstText, readPinnedSpans, traceRoot } from '../trace-evidence';
import { runToolSelectionPreset, TOOL_SELECTION_PRESET_ID } from './agent-tool-selection-evaluator';
import { runToolSuccessRatePreset, TOOL_SUCCESS_RATE_PRESET_ID } from './agent-tool-success-rate-evaluator';
import { runToolUtilizationPreset, TOOL_UTILIZATION_PRESET_ID } from './agent-tool-utilization-evaluator';
import { AGENT_TRAJECTORY_PRESET_IDS, runAgentTrajectoryPreset } from './agent-trajectory-preset-evaluators';
import { trajectoryContext, type FaithfulPresetContext } from './context';
import { RAS_DETECTION_RECOVERY_PRESET_ID, runRasReliabilityPreset, type RasEventEvidence } from './ras-reliability-evaluator';
import { runTraceQualityPreset } from './trajectory-quality';

type EvaluateTrajectory = (judge: PresetJudge, input: FaithfulPresetContext, caseId: string,
  events: RasEventEvidence[]) => Promise<EvaluatorOutput>;

export type ReadEvaluatorFaultEvents = (context: CallContext, taskId: string, traceId: string) => Promise<readonly RasEventEvidence[]>;

const evaluators: readonly (readonly [string, EvaluateTrajectory])[] = [
  ['preset-agent-trace-quality', runTraceQualityPreset],
  ...AGENT_TRAJECTORY_PRESET_IDS.map(key => [key, (judge: PresetJudge, ctx: FaithfulPresetContext) =>
    runAgentTrajectoryPreset(key, judge, ctx)] as const),
  [TOOL_UTILIZATION_PRESET_ID, runToolUtilizationPreset],
  [TOOL_SELECTION_PRESET_ID, runToolSelectionPreset],
  [TOOL_SUCCESS_RATE_PRESET_ID, runToolSuccessRatePreset],
  [RAS_DETECTION_RECOVERY_PRESET_ID, (judge, input, _caseId, events) => runRasReliabilityPreset(judge, input, events)],
];

export function createEvaluators(judge: BuiltinEvaluatorJudge, readFaultEvents?: ReadEvaluatorFaultEvents): readonly Evaluator[] {
  return evaluators.map(([key, grade]) => {
    const identity = { key, version: '1.0.0' };
    return {
      ...identity,
      required: ['trajectory'],
      async evaluate(context, input, reader) {
        const spans = await readPinnedSpans(context, input, reader);
        if (!spans.length) return asEvaluatorResult(identity, input.caseId, { summary: '缺少可用于评分的固定 Trace。' });
        const facts = trajectoryContext(input, spans);
        let events: RasEventEvidence[] = [];
        if (key === RAS_DETECTION_RECOVERY_PRESET_ID) {
          const root = traceRoot(spans);
          const taskId = firstText(root?.attributes['task.id'], root?.attributes.taskId, root?.attributes['agent_insight.task_id']);
          const traceId = root?.traceId;
          if (readFaultEvents && taskId && traceId) events = [...await readFaultEvents(context, taskId, traceId)];
        }
        const result = await grade(request => judge(context, request), facts, input.caseId, events);
        return asEvaluatorResult(identity, input.caseId, result);
      },
    };
  });
}

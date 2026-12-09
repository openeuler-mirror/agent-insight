import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { TrajectoryResult } from '../trajectory-evaluation-service';

export interface TrajectoryJudgementInput {
  caseInput: string;
  datasetInput?: string;
  output: string;
  expectedOutput?: string;
  referenceTrajectory?: string;
  evaluationFocus?: string;
  steps: readonly { index: number; kind: string; name: string; input?: string; output?: string; parent?: string; status?: string }[];
  omittedSteps: number;
}

export type TrajectoryJudge = (context: WorkspaceContext, prompt: string, model?: string) => Promise<string>;

export type JudgeScores = Pick<TrajectoryResult, 'trajectoryScore' | 'resultEvaluationScore' | 'dimensionScores' |
  'reasonText' | 'deviationSteps' | 'rootCauseStep' | 'rawAnalysis'>;

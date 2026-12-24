import type { AgentRuntimeTool } from '../../../foundation/agent-runtime/interfaces/agent-runtime';
import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { TrajectoryResult } from '../trajectory-evaluation-service';

export interface TrajectoryJudgementInput {
  caseInput: string;
  /** For paired jobs, distinguishes observed Trace input from the dataset fallback in older displays. */
  caseInputFromTrace?: boolean;
  datasetInput?: string;
  output: string;
  expectedOutput?: string;
  referenceTrajectory?: string;
  evaluationFocus?: string;
  steps: readonly { index: number; kind: string; name: string; input?: string; output?: string; parent?: string; status?: string }[];
  omittedSteps: number;
}

export type TrajectoryJudge = (context: WorkspaceContext, prompt: string, model?: string, system?: string,
  tools?: readonly AgentRuntimeTool[]) => Promise<string>;

export type JudgeScores = Pick<TrajectoryResult, 'trajectoryScore' | 'resultEvaluationScore' | 'dimensionScores' |
  'reasonText' | 'deviationSteps' | 'rootCauseStep' | 'rawAnalysis'>;

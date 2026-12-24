import type { TrajectoryJudgementInput } from './trajectory-judge';
import type { CallContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { EvaluationEvidenceReader, EvaluatorInput, EvaluatorRef, EvaluatorResult, EvaluatorRunSettings } from '../evaluation-service';
import type { ExperimentPlan, PinnedTrajectoryEvaluator } from '../experiment-service';

export interface GradingItem {
  ref: EvaluatorRef;
  input: EvaluatorInput;
  settings?: EvaluatorRunSettings;
  defaults?: ExperimentPlan['evaluatorDefaults'];
  custom?: PinnedTrajectoryEvaluator;
  requiresTrace?: boolean;
  recorded?: TrajectoryJudgementInput;
}

export interface GradingSandbox {
  /** Check the deployment runtime before dispatch. Only Docker-backed graders need preparation. */
  prepare?(): Promise<string>;
  grade(context: CallContext, items: readonly GradingItem[], reader: EvaluationEvidenceReader, source?: ArtifactRef): Promise<EvaluatorResult[]>;
}

import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { BuiltinJudgeCall } from '../evaluator-judge';
import type { PinnedTrajectoryEvaluator } from '../experiment-service';
import type { TrajectoryJudge } from './trajectory-judge';

export type { PinnedTrajectoryEvaluator } from '../experiment-service';

export type ResolveTrajectoryEvaluator = (context: WorkspaceContext, id: string, version?: string) => Promise<PinnedTrajectoryEvaluator>;
export type RunEvaluatorSkillTool = (context: WorkspaceContext, bundle: ArtifactRef,
  operation: 'read' | 'run', path: string, input: string) => Promise<string>;
export interface EvaluatorTraceStep {
  readonly name: string;
  readonly kind: 'llm' | 'tool';
  readonly judge?: BuiltinJudgeCall;
  readonly startedAt: number;
  readonly endedAt: number;
}
export interface CustomExperimentEvaluators {
  resolve: ResolveTrajectoryEvaluator;
  /** Provided by the verifier. The server resolves definitions without running the judge locally. */
  judge?: TrajectoryJudge;
  skillTool?: RunEvaluatorSkillTool;
  recordTrace?(context: WorkspaceContext, record: {
    evaluator: Pick<PinnedTrajectoryEvaluator, 'id' | 'name' | 'version' | 'model'>;
    caseId?: string;
    gradingTrialId?: string;
    otlp?: Uint8Array;
    timing?: { startedAt: number; endedAt: number };
    agentName?: string;
    input: string;
    output: string;
    steps: readonly EvaluatorTraceStep[];
  }): Promise<string | undefined>;
}

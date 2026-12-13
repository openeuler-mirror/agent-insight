import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { PinnedTrajectoryEvaluator } from '../experiment-service';
import type { TrajectoryJudge } from './trajectory-judge';

export type { PinnedTrajectoryEvaluator } from '../experiment-service';

export type ResolveTrajectoryEvaluator = (context: WorkspaceContext, id: string, version?: string) => Promise<PinnedTrajectoryEvaluator>;
export type RunEvaluatorSkillTool = (context: WorkspaceContext, bundle: ArtifactRef,
  operation: 'read' | 'run', path: string, input: string) => Promise<string>;
export interface EvaluatorTraceStep {
  readonly name: string;
  readonly kind: 'llm' | 'tool';
  readonly startedAt: number;
  readonly endedAt: number;
}
export interface CustomExperimentEvaluators {
  resolve: ResolveTrajectoryEvaluator;
  judge: TrajectoryJudge;
  skillTool?: RunEvaluatorSkillTool;
  recordTrace?(context: WorkspaceContext, record: {
    evaluator: PinnedTrajectoryEvaluator;
    agentName?: string;
    input: string;
    output: string;
    steps: readonly EvaluatorTraceStep[];
  }): Promise<string | undefined>;
}

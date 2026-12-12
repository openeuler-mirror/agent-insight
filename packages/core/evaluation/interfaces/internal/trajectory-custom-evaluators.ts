import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';
import type { TrajectoryJudge } from './trajectory-judge';

export interface PinnedTrajectoryEvaluator {
  id: string;
  name: string;
  version: string;
  category?: 'res' | 'traj';
  systemPrompt: string;
  userPrompt?: string;
  model?: string;
  criteria?: readonly { readonly label: string; readonly note?: string }[];
  skills?: readonly { readonly name: string; readonly rubric: string; readonly bundle?: ArtifactRef }[];
}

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

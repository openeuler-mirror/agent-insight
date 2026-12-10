import type { WorkspaceContext } from '../../../foundation/common/context/call-context';

export interface PinnedTrajectoryEvaluator {
  id: string;
  name: string;
  version: string;
  systemPrompt: string;
  userPrompt?: string;
  model?: string;
  criteria?: readonly { readonly label: string; readonly note?: string }[];
  skills?: readonly { readonly name: string; readonly rubric: string }[];
}

export type ResolveTrajectoryEvaluator = (context: WorkspaceContext, id: string, version?: string) => Promise<PinnedTrajectoryEvaluator>;

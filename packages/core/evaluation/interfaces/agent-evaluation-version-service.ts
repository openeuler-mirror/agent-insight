import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { EvaluationAsset } from './evaluation-service';

export interface EvaluationAgentIdentity {
  readonly platform: string;
  readonly agentName: string;
}

export interface AgentEvaluationVersion extends EvaluationAsset {
  readonly source: 'baseline' | 'declaration';
  readonly note?: string;
  readonly externalVersion?: string;
  readonly registeredAt?: string;
}

export interface AgentEvaluationVersionHistory {
  readonly agent: EvaluationAgentIdentity;
  readonly versions: readonly AgentEvaluationVersion[];
}

export interface AgentEvaluationVersionDraft extends EvaluationAgentIdentity {
  readonly note: string;
  readonly externalVersion?: string;
}

export interface AgentEvaluationVersionService {
  listVersions(context: WorkspaceContext, agent: EvaluationAgentIdentity): Promise<AgentEvaluationVersionHistory>;
  registerVersion(context: WorkspaceContext, draft: AgentEvaluationVersionDraft, key: string): Promise<AgentEvaluationVersion>;
}

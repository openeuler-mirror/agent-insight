import type { AgentEvaluationVersion } from '../agent-evaluation-version-service';

export interface Declaration {
  readonly keyDigest: string;
  readonly version: AgentEvaluationVersion;
}

export type AgentEvaluationVersionState = readonly Declaration[];

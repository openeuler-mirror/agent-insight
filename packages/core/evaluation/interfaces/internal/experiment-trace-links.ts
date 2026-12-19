import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ArtifactRef } from '../../../foundation/common/shared-interfaces/artifact-ref';

export type ResolveSourceTrace = (context: WorkspaceContext, source: ArtifactRef) => Promise<string | undefined>;

export interface PendingTraceLink {
  caseId: string;
  source: ArtifactRef;
  deadline: number;
  due: number;
  token?: string;
}

export interface TraceLinkClaim {
  ownerId: string;
  experimentId: string;
  token: string;
  links: readonly PendingTraceLink[];
}

export interface ExperimentTraceLinkRecords {
  claim(context: WorkspaceContext, now: number): Promise<TraceLinkClaim | undefined>;
  finish(context: WorkspaceContext, claim: TraceLinkClaim, resolved: ReadonlyMap<string, string>, now: number): Promise<void>;
}

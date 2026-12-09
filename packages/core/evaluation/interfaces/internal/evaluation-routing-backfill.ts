import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ApiError } from '../../../foundation/common/errors/safe-error';
import type { BackfillRoutingRequest, RoutingBackfill } from '../evaluation-configuration-service';

export type RoutingResult = RoutingBackfill['results'][number];

export type RoutingCandidate = { id: string; query: string; owner: string; json: string };

export type RoutingUpdate = { candidate: RoutingCandidate; result: RoutingResult };

export interface RoutingBackfillRepository {
  claim(context: WorkspaceContext, key: string, digest: string, leaseMs: number):
    Promise<{ token: string } | { result: RoutingBackfill }>;
  renew(context: WorkspaceContext, key: string, token: string, leaseMs: number): Promise<boolean>;
  abandon(context: WorkspaceContext, key: string, token: string): Promise<void>;
  candidates(context: WorkspaceContext, options: BackfillRoutingRequest):
    Promise<{ count: number; items: readonly RoutingCandidate[] }>;
  finish(context: WorkspaceContext, key: string, token: string, count: number, rows: readonly RoutingUpdate[],
    conflict: () => ApiError): Promise<RoutingBackfill>;
}

export interface RoutingBackfillOptions {
  readonly completeText: (context: WorkspaceContext, prompt: string) => Promise<string | undefined>;
  readonly canBackfillAll: (context: WorkspaceContext) => boolean;
  readonly leaseMs: number;
}

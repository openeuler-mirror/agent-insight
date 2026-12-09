import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { EvaluationConfiguration } from '../evaluation-configuration-service';
import type { RoutingBackfillOptions } from './evaluation-routing-backfill';

export type ParseClaim = {
  owner: string; key: string; token: string; requestId: string; json: string; document?: string;
  configuration: EvaluationConfiguration;
};

export interface ConfigurationReparseRepository {
  enqueue(context: WorkspaceContext, id: string, key: string): Promise<void>;
  claim(context: WorkspaceContext, leaseMs: number): Promise<ParseClaim | undefined>;
  renew(context: WorkspaceContext, claim: ParseClaim, leaseMs: number): Promise<boolean>;
  finish(context: WorkspaceContext, claim: ParseClaim, configuration: EvaluationConfiguration): Promise<boolean>;
}

export interface ConfigurationParseOptions extends RoutingBackfillOptions {
  readonly readSkillActions?: (context: WorkspaceContext, name: string, version: number | null) => Promise<readonly string[]>;
}

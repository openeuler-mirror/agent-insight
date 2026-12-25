import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { EvaluationConfiguration } from './evaluation-configuration';

export type ParseClaim = {
  owner: string; key: string; token: string; requestId: string; json: string; document?: string;
  configuration: EvaluationConfiguration;
};

export interface ConfigurationReparseRepository {
  claim(context: WorkspaceContext, leaseMs: number): Promise<ParseClaim | undefined>;
  renew(context: WorkspaceContext, claim: ParseClaim, leaseMs: number): Promise<boolean>;
  finish(context: WorkspaceContext, claim: ParseClaim, configuration: EvaluationConfiguration): Promise<boolean>;
}

export interface ConfigurationParseOptions {
  readonly leaseMs: number;
  readonly completeText: (context: WorkspaceContext, prompt: string) => Promise<string | undefined>;
  readonly readSkillActions?: (context: WorkspaceContext, name: string, version: number | null) => Promise<readonly string[]>;
}

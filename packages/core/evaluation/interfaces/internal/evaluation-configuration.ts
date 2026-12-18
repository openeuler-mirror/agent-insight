import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { EvaluationConfiguration } from '../evaluation-configuration-service';
import type { RoutingBackfillRepository } from './evaluation-routing-backfill';
import type { ConfigurationReparseRepository } from './evaluation-configuration-reparse';

export interface SavedConfiguration {
  readonly configuration: EvaluationConfiguration;
  readonly document?: string;
}

export interface EvaluationConfigurationRepository {
  list(context: WorkspaceContext): Promise<readonly EvaluationConfiguration[]>;
  read(context: WorkspaceContext, id: string): Promise<EvaluationConfiguration | undefined>;
  create(context: WorkspaceContext, key: string, fingerprint: string, make: () => SavedConfiguration): Promise<EvaluationConfiguration>;
  replace(context: WorkspaceContext, key: string, fingerprint: string, make: () => readonly SavedConfiguration[]): Promise<void>;
  readonly routingBackfill: RoutingBackfillRepository;
  readonly reparse: ConfigurationReparseRepository;
}

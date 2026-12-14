import type { ObservationFrameworkService } from '../observation-framework-service';
import type { ReportedCollaborationsService } from '../observation-relationships-service';

export interface TelemetryIngestionOptions {
  framework?: Pick<ObservationFrameworkService, 'supplementClaudeContext' | 'bindClaudeLogTrace'>;
  collaborations?: Pick<ReportedCollaborationsService, 'recordCollaboration' | 'bindCollaboration'>;
}

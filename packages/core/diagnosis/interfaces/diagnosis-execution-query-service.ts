import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservedExecution, ObservedExecutionQuery } from '../../observation/interfaces/observation-browser-service';
export interface DiagnosisExecutionQuery extends Omit<ObservedExecutionQuery, 'excludeExecutionIds'> {
  readonly diagnosis?: 'all' | 'unreviewed';
}
export interface DiagnosisExecutionQueryService {
  /** Filter diagnosis status before pagination; total uses the identical authorized filter. */
  list(context: WorkspaceContext, query: DiagnosisExecutionQuery): Promise<{
    readonly items: readonly ObservedExecution[];
    readonly total: number;
    readonly nextCursor?: string;
  }>;
}

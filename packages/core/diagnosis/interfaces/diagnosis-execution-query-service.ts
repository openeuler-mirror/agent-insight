import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservedExecution, ObservedExecutionQuery } from '../../observation/interfaces/observation-browser-service';
export interface DiagnosisExecutionQuery extends Omit<ObservedExecutionQuery, 'excludeExecutionIds' | 'excludeExecutionSets'> {
  readonly diagnosis?: 'all' | 'unreviewed';
}
export interface DiagnosisExecutionQueryService {
  /** Filter before pagination; unreviewed cursors pin the first-page membership version for rows and total. */
  list(context: WorkspaceContext, query: DiagnosisExecutionQuery): Promise<{
    readonly items: readonly ObservedExecution[];
    readonly total: number;
    readonly nextCursor?: string;
  }>;
}

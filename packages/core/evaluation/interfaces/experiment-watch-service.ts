import type { WorkspaceContext } from '../../foundation/common/context/call-context';

export interface ExperimentWatchService {
  isEnabled(context: WorkspaceContext, experimentId: string): Promise<boolean>;
  stop(context: WorkspaceContext, experimentId: string): Promise<{ readonly watchMode: false }>;
}

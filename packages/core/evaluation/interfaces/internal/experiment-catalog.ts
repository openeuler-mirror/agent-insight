import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { ExperimentListQuery } from '../experiment-service';

export type ExperimentListIndex = (context: WorkspaceContext, query: ExperimentListQuery) => Promise<{
  readonly entries: readonly { id: string; benchmark: boolean; workbench?: boolean }[];
  readonly total: number;
}>;

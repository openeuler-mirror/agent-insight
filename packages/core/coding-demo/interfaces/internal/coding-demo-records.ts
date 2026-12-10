import type { WorkspaceContext } from '../../../foundation/common/context/call-context';
import type { DemoSessionView } from '../types';

export interface CodingDemoRecords {
  current(context: WorkspaceContext): Promise<DemoSessionView | undefined>;
  get(context: WorkspaceContext, id: string): Promise<DemoSessionView | undefined>;
  create(context: WorkspaceContext, session: DemoSessionView): Promise<DemoSessionView>;
  change(context: WorkspaceContext, id: string,
    change: (current: DemoSessionView) => DemoSessionView): Promise<DemoSessionView | undefined>;
}

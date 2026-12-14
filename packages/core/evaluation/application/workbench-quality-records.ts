import type { CallContext, WorkspaceContext } from '../../foundation/common/context/call-context';

export const qualityContext = (context: CallContext): WorkspaceContext =>
  ({ ...context, workspaceId: 'workspaceId' in context && typeof context.workspaceId === 'string' ? context.workspaceId : context.projectId });

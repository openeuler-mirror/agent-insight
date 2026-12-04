import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ModelProtocolPath, ModelProxyReply, TaskModelRequest } from '../../foundation/task-model/task-model-service';

export interface CaptureModelService {
  forward(context: WorkspaceContext, path: ModelProtocolPath, input: TaskModelRequest): Promise<ModelProxyReply>;
}

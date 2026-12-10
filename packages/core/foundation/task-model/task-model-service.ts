import type { CallContext } from '../common/context/call-context';

export type ModelProtocolPath = 'v1/chat/completions' | 'v1/messages';

export interface OfflineModelRequest {
  readonly model?: string;
  readonly inputTokens: number;
  readonly maxTokens?: number;
  readonly stream: boolean;
  readonly includeUsage: boolean;
}

export interface TaskModelRequest extends OfflineModelRequest {
  readonly payload: Readonly<Record<string, unknown>>;
}

export type OfflineModelReply =
  | { readonly kind: 'json'; readonly body: Record<string, unknown>; readonly totalTokens: number }
  | { readonly kind: 'sse'; readonly events: readonly { event?: string; data: string }[]; readonly totalTokens: number };

export type ModelProxyReply = OfflineModelReply | { readonly kind: 'stream'; readonly chunks: AsyncIterable<Uint8Array> };
export interface ModelProxySummary {
  finishReason?: string;
  reasoningTokens?: number;
  text: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface TaskModelStart {
  readonly query?: string;
  readonly label?: string;
  readonly model?: string;
}

export interface TaskModelStarted {
  readonly status: 'ok';
  readonly task_id: string;
  readonly label?: string;
  readonly query?: string;
  readonly message: string;
}

export interface TaskModelCompleted {
  readonly status: 'ok';
  readonly summary: {
    readonly task_id: string;
    readonly framework: string;
    readonly duration: number;
    readonly tokens: number;
    readonly skills: readonly { name: string; version?: string }[];
    readonly query_preview?: string;
  };
  readonly upload_result: {
    readonly mode: 'mock' | 'native';
    readonly traceId?: string;
    readonly receiptId?: string;
    readonly archived: boolean;
    readonly modelCalls: number;
  };
}

export interface TaskModelProxyService {
  start(context: CallContext, taskId: string, input: TaskModelStart): Promise<TaskModelStarted>;
  complete(context: CallContext, taskId: string): Promise<TaskModelCompleted>;
  forward(context: CallContext, taskId: string, path: ModelProtocolPath, input: TaskModelRequest): Promise<ModelProxyReply>;
}

export interface UploadedDocument {
  readonly filename: string;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface DocumentParser {
  parse(context: CallContext, document: UploadedDocument): Promise<{ readonly content: string }>;
}

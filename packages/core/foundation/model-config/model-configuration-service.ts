import type { CallContext } from '../common/context/call-context';

export interface ModelConnection {
  provider: string;
  model: string;
  protocol: 'openai-compatible' | 'anthropic';
  testTimeoutMs: number;
  /** Optional ceiling chosen for a custom model. */
  maxTokens?: number;
  baseUrl?: string;
  apiKey?: string | null;
  headers?: Record<string, string> | null;
}

export interface ModelUsage {
  model: string;
  /** Omitted when the provider chooses the output limit. */
  maxOutputTokens?: number;
  durationMs: number;
  finishReason?: string;
  failureCode?: string;
  transportCode?: string;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  result: 'completed' | 'truncated' | 'failed';
}

export interface ModelCallMetadata {
  operation?: string;
  taskId?: string;
  attempt?: number;
  onUsage?: (usage: ModelUsage) => void;
}
export interface ModelCompletionOptions extends ModelCallMetadata {
  system?: string;
  retryOnTruncation?: boolean;
  timeoutMs?: number;
  maxOutputTokens?: number;
  json?: boolean;
  /** Prefer direct output where the provider explicitly supports a non-thinking mode. */
  preferDirectResponse?: boolean;
  requireActive?: boolean;
}

export type SearchProvider = 'tavily' | 'none';
export type ModelSettingsChange =
  | { action: 'saveModel'; configId?: string; config: ModelConnection & { name: string } }
  | { action: 'deleteModel'; configId: string }
  | { action: 'activateModel'; configId: string }
  | { action: 'setSearch'; provider: SearchProvider; apiKey?: string | null };

export interface ModelSummary extends Pick<ModelConnection, 'model' | 'provider' | 'protocol' | 'testTimeoutMs' | 'maxTokens' | 'baseUrl'> {
  id: string;
  name: string;
  credentialConfigured: boolean;
  apiKeyConfigured?: boolean;
  customHeaderCount?: number;
}

export interface ModelSettings {
  configs: ModelSummary[];
  activeConfigId: string | null;
  searchProvider: SearchProvider;
  searchCredentialConfigured: boolean;
}

export interface ModelPrice {
  key: string;
  inputTokenPrice: number;
  outputTokenPrice: number;
  cacheReadInputTokenPrice: number | null;
  cacheCreationInputTokenPrice: number | null;
  contextWindow: number | null;
}

export interface ModelPricing {
  currency: string;
  isAdmin: boolean;
  builtin: ModelPrice[];
  custom: ModelPrice[];
  observed: { model: string; hasPricing: boolean; source: 'default' | 'custom' | null }[];
}

export interface ModelConfigurationService {
  readSettings(context: CallContext, view?: 'registry'): Promise<ModelSettings>;
  updateSettings(context: CallContext, change: ModelSettingsChange): Promise<ModelSettings>;
  testConnection(context: CallContext, input: { configId?: string; config?: ModelConnection }): Promise<{
    success: true; elapsedMs: number; timeoutMs: number;
  }>;
  readPricing(context: CallContext): Promise<ModelPricing>;
  replacePricing(context: CallContext, prices: ModelPrice[]): Promise<{ ok: true; count: number }>;
}

/** Server-only resolution. Never serialize this snapshot into a job, log or HTTP response. */
export interface RuntimeModel {
  limit?: { context: number; output: number };
  revision: string;
  model: string;
  protocol: ModelConnection['protocol'];
  baseURL: string;
  apiKey?: string;
  headers?: Record<string, string>;
}

export interface RuntimeModelSource {
  resolveRuntimeModel(context: CallContext): Promise<RuntimeModel | undefined>;
}

export interface ModelGenerationService {
  bindModel(context: CallContext, configId?: string): Promise<{ configId: string; revision: string }>;
  completeBoundText(context: CallContext, binding: { configId: string; revision: string }, prompt: string, options?: ModelCompletionOptions): Promise<string>;
  completeText(context: CallContext, configId: string, prompt: string, options?: ModelCompletionOptions): Promise<string>;
  search(context: CallContext, query: string): Promise<readonly { title: string; url: string; content: string }[]>;
}

export type ModelProtocolPath = 'v1/chat/completions' | 'v1/messages';

export interface ModelForwardRequest {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly model?: string;
  readonly inputTokens: number;
  readonly maxTokens?: number;
  readonly stream: boolean;
  readonly includeUsage: boolean;
}

export type ModelProxyReply =
  | { readonly kind: 'json'; readonly body: Record<string, unknown>; readonly totalTokens: number }
  | { readonly kind: 'stream'; readonly chunks: AsyncIterable<Uint8Array> };

export interface ModelProxySummary {
  finishReason?: string;
  reasoningTokens?: number;
  text: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface ModelForwardOptions extends ModelCallMetadata {
  /** Preserve HTTP status and retryability for callers with an attempt policy. */
  readonly reportHttpErrors?: boolean;
  readonly maxOutputTokens?: number;
  readonly timeoutMs?: number;
}

export interface BoundModelForwarder {
  forwardBoundRequest(context: CallContext, binding: { configId: string; revision: string }, path: ModelProtocolPath,
    input: ModelForwardRequest, options?: ModelForwardOptions): Promise<ModelProxyReply>;
}

export interface ModelRequestForwarder {
  forwardRequest(context: CallContext, configId: string, path: ModelProtocolPath, input: ModelForwardRequest,
    onComplete?: (summary: ModelProxySummary) => Promise<void>, options?: ModelForwardOptions): Promise<ModelProxyReply>;
}

export interface ModelTextRequest extends ModelCallMetadata {
  readonly system: string;
  readonly user: string;
  readonly temperature: number;
  readonly maxOutputTokens?: number;
  readonly seed: number;
  readonly topP: number;
  readonly preferNonReasoning: boolean;
  readonly includeStreamFlag: boolean;
}

export interface ModelTextForwarder {
  (context: CallContext, request: ModelTextRequest): Promise<{
    readonly text: string;
    readonly finishReason?: string;
  }>;
}

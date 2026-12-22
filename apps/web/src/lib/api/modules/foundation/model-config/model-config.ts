import { clientMessage, createUiError } from '../../../../../i18n/client-message';
import { requestResponse } from '../../../shared/json-request';
import { ApiRequestError } from '../../../../shared/errors/api-request';

export type ModelProtocol = 'openai-compatible' | 'anthropic';
export interface ModelConnectionInput {
  provider: string;
  model: string;
  protocol: ModelProtocol;
  testTimeoutMs: number;
  maxTokens?: number;
  baseUrl?: string;
  apiKey?: string | null;
  headers?: Record<string, string> | null;
}
export type ModelSettingsChange =
  | { action: 'saveModel'; configId?: string; config: ModelConnectionInput & { name: string } }
  | { action: 'deleteModel' | 'activateModel'; configId: string }
  | { action: 'setSearch'; provider: ModelSettings['searchProvider']; apiKey?: string | null };

export interface ModelSummary {
  id: string;
  name: string;
  provider: string;
  model?: string;
  baseUrl?: string;
  credentialConfigured: boolean;
  apiKeyConfigured?: boolean;
  customHeaderCount?: number;
  protocol?: ModelProtocol;
  testTimeoutMs?: number;
  maxTokens?: number;
}

export interface ModelSettings {
  configs: ModelSummary[];
  activeConfigId: string | null;
  searchProvider: 'tavily' | 'none';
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
  isAdmin?: boolean;
  builtin: ModelPrice[];
  custom: ModelPrice[];
  observed: { model: string; hasPricing: boolean; source: 'default' | 'custom' | null }[];
}

function responseError() {
  return createUiError("web.errors.modelConfig.apiResponseError", "WEB_API_RESPONSE_ERROR");
}

function parseModel(value: Partial<ModelSummary> | null, registry: boolean): ModelSummary {
  if (typeof value?.id !== 'string' || typeof value.name !== 'string' || typeof value.provider !== 'string' ||
      typeof value.credentialConfigured !== 'boolean' || (value.model !== undefined && typeof value.model !== 'string')) {
    throw responseError();
  }
  const { id, name, provider, model, credentialConfigured, protocol, testTimeoutMs, maxTokens, baseUrl, apiKeyConfigured, customHeaderCount } = value;
  const address = registry && typeof baseUrl === 'string' && URL.canParse(baseUrl) ? new URL(baseUrl) : undefined;
  const endpoint = address && ['http:', 'https:'].includes(address.protocol) &&
    !address.username && !address.password && !address.search && !address.hash ? address.toString() : undefined;
  return {
    id, name, provider, credentialConfigured,
    ...(model === undefined ? {} : { model }),
    ...(endpoint ? { baseUrl: endpoint } : {}),
    ...(registry && typeof apiKeyConfigured === 'boolean' ? { apiKeyConfigured } : {}),
    ...(registry && typeof customHeaderCount === 'number' && Number.isSafeInteger(customHeaderCount) && customHeaderCount >= 0 ? { customHeaderCount } : {}),
    ...(protocol === 'openai-compatible' || protocol === 'anthropic' ? { protocol } : {}),
    ...(typeof testTimeoutMs === 'number' ? { testTimeoutMs } : {}),
    ...(provider === 'custom' && typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens >= 1 && maxTokens <= 32768 && { maxTokens }),
  };
}

function parseSettings(response: Partial<ModelSettings>, registry = false): ModelSettings {
  const { configs, activeConfigId, searchProvider, searchCredentialConfigured } = response;
  if (!Array.isArray(configs) || (activeConfigId !== null && typeof activeConfigId !== 'string') ||
      (searchProvider !== 'none' && searchProvider !== 'tavily') || typeof searchCredentialConfigured !== 'boolean') {
    throw responseError();
  }
  return { configs: configs.map(model => parseModel(model, registry)), activeConfigId, searchProvider, searchCredentialConfigured };
}

export function createModelConfigClient(transport: typeof fetch = fetch) {
  const settingsPath = (projectId: string) => `/v1/projects/${encodeURIComponent(projectId)}/platform/model-config`;

  async function request<T>(path: string, signal?: AbortSignal, method?: 'POST' | 'PUT', payload?: object): Promise<T> {
    let response: Response;
    try {
      response = await requestResponse(transport, path, signal, method ? {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      } : undefined);
    } catch (error) {
      if (method === 'POST' && error instanceof ApiRequestError) {
        const message = path.endsWith('/test')
          ? clientMessage(error.details.code === 'MODEL_CONNECTION_TIMEOUT'
            ? 'web.errors.model-config.connectionTimedOut' : 'web.errors.model-config.connectionFailed')
          : clientMessage('web.errors.model-config.settingsFailed');
        throw new ApiRequestError(error.status, { ...error.details, message });
      }
      throw error;
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object') throw responseError();
    return body as T;
  }

  return {
    async getSettings(projectId: string, signal?: AbortSignal): Promise<ModelSettings> {
      return parseSettings(await request(settingsPath(projectId), signal));
    },
    async getRegistry(projectId: string, signal?: AbortSignal): Promise<ModelSettings> {
      return parseSettings(await request(settingsPath(projectId) + '?view=registry', signal), true);
    },
    async updateSettings(projectId: string, change: ModelSettingsChange, signal?: AbortSignal): Promise<ModelSettings> {
      return parseSettings(await request(settingsPath(projectId), signal, 'POST', change));
    },
    async testModel(projectId: string, input: { configId?: string; config?: ModelConnectionInput }, signal?: AbortSignal) {
      const body = await request<{ success?: boolean; elapsedMs?: number; timeoutMs?: number }>(
        `${settingsPath(projectId)}/test`, signal, 'POST', input,
      );
      if (body.success !== true || typeof body.elapsedMs !== 'number' || typeof body.timeoutMs !== 'number') throw responseError();
      return { elapsedMs: body.elapsedMs, timeoutMs: body.timeoutMs };
    },
    async getPricing(signal?: AbortSignal): Promise<ModelPricing> {
      const response = await request<Partial<ModelPricing>>('/v1/platform/modelconfig/pricing', signal);
      const { currency, builtin, custom, observed, isAdmin } = response;
      if (typeof currency !== 'string' || !Array.isArray(builtin) || !Array.isArray(custom) || !Array.isArray(observed)) {
        throw responseError();
      }
      return { currency, builtin, custom, observed, isAdmin: isAdmin === true };
    },
    async updatePricing(custom: ModelPrice[], signal?: AbortSignal) {
      const entries = Object.fromEntries(custom.map(({ key, ...price }) => [key, price]));
      const result = await request<{ ok?: boolean }>('/v1/platform/modelconfig/pricing', signal, 'PUT', { custom: entries });
      if (result.ok !== true) throw responseError();
    },
  };
}

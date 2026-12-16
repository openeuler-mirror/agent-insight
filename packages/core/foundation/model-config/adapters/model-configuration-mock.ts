import { randomUUID } from 'node:crypto';
import type { CallContext } from '../../common/context/call-context';
import { modelConfigError, registryBaseUrl } from '../model-configuration-input';
import type { ModelConfigurationService, ModelConnection, ModelPrice, ModelSettings, ModelSummary, SearchProvider } from '../model-configuration-service';
import { modelPricingView } from '../model-pricing-view';

interface StoredModel {
  summary: ModelSummary;
  baseUrl?: string;
  hasKey: boolean;
  headerCount: number;
}

interface Settings {
  models: Map<string, StoredModel>;
  active: string | null;
  searchProvider: SearchProvider;
  hasSearchKey: boolean;
}

function view(state: Settings, registry = false): ModelSettings {
  return structuredClone({
    configs: [...state.models.values()].map(row => {
      const endpoint = registry ? registryBaseUrl(row.baseUrl) : undefined;
      return { ...row.summary, ...(registry && { apiKeyConfigured: row.hasKey, customHeaderCount: row.headerCount }),
        ...(endpoint && { baseUrl: endpoint }) };
    }), activeConfigId: state.active,
    searchProvider: state.searchProvider, searchCredentialConfigured: state.hasSearchKey,
  });
}

function requireModel(state: Settings, id: string) {
  const model = state.models.get(id);
  if (!model) throw modelConfigError('MODEL_CONFIGURATION_NOT_FOUND', 'not-found', 'Model configuration not found.');
  return model;
}

function testTarget(config: ModelConnection) {
  if (config.provider === 'custom' && !config.baseUrl) {
    throw modelConfigError('MODEL_CONFIGURATION_TARGET_REQUIRED', 'invalid-input', 'A URL is required for a custom model.');
  }
  if (config.baseUrl && new URL(config.baseUrl).hostname.endsWith('.invalid')) {
    throw modelConfigError('MODEL_CONNECTION_SIMULATION_FAILED', 'upstream-failure', 'Model connection simulation failed.');
  }
}

export function createModelConfigurationMock(canWritePrices: (context: CallContext) => boolean): ModelConfigurationService {
  const owners = new Map<string, Settings>();
  const projectPrices = new Map<string, ModelPrice[]>();

  function settings(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let state = owners.get(key);
    if (!state) {
      state = { models: new Map(), active: null, searchProvider: 'none', hasSearchKey: false };
      owners.set(key, state);
    }
    return state;
  }

  return {
    async readSettings(context, selectedView) {
      return view(settings(context), selectedView === 'registry');
    },
    async updateSettings(context, change) {
      if (!canWritePrices(context)) {
        throw modelConfigError('MODEL_CONFIGURATION_FORBIDDEN', 'forbidden',
          'Project administrator permission is required to change model configuration.');
      }
      const state = settings(context);
      if (change.action === 'setSearch') {
        state.searchProvider = change.provider;
        if (change.apiKey !== undefined) state.hasSearchKey = Boolean(change.apiKey);
        return view(state);
      }
      const before = change.configId === undefined ? undefined : requireModel(state, change.configId);
      if (change.action === 'saveModel') {
        const { name, provider, model, protocol, testTimeoutMs, maxTokens, baseUrl, apiKey, headers } = change.config;
        const sameProvider = before?.summary.provider === provider && before.summary.protocol === protocol;
        const target = baseUrl ?? (sameProvider ? before?.baseUrl : undefined);
        testTarget({ ...change.config, baseUrl: target });
        const keep = sameProvider && target === before?.baseUrl;
        const hasKey = apiKey === undefined ? Boolean(keep && before?.hasKey) : Boolean(apiKey);
        const headerCount = headers === undefined && keep ? before?.headerCount ?? 0 : Object.keys(headers ?? {}).length;
        const id = change.configId ?? randomUUID();
        const summary = { id, name, provider, model, protocol, testTimeoutMs,
          ...(maxTokens !== undefined && { maxTokens }), credentialConfigured: hasKey || headerCount > 0 };
        state.models.set(id, { summary, baseUrl: target, hasKey, headerCount });
        state.active ??= id;
      } else if (change.action === 'activateModel') {
        state.active = change.configId;
      } else {
        state.models.delete(change.configId);
        if (state.active === change.configId) state.active = state.models.keys().next().value ?? null;
      }
      return view(state);
    },
    async testConnection(context, { configId, config }) {
      if (!canWritePrices(context)) {
        throw modelConfigError('MODEL_CONFIGURATION_FORBIDDEN', 'forbidden',
          'Project administrator permission is required to change model configuration.');
      }
      const before = configId === undefined ? undefined : requireModel(settings(context), configId);
      const baseUrl = config?.baseUrl ?? (config === undefined ||
        (before?.summary.provider === config.provider && before.summary.protocol === config.protocol) ? before?.baseUrl : undefined);
      const connection = config ?? before?.summary;
      if (!connection) throw modelConfigError('MODEL_CONFIGURATION_TARGET_REQUIRED', 'invalid-input', 'Select a model to test.');
      testTarget({ ...connection, baseUrl });
      return { success: true, elapsedMs: 12, timeoutMs: connection.testTimeoutMs };
    },
    async readPricing(context) {
      const custom = projectPrices.get(context.projectId) ?? [];
      const models = [...settings(context).models.values()].map(row => row.summary.model);
      return modelPricingView(canWritePrices(context), structuredClone(custom), models);
    },
    async replacePricing(context, custom) {
      if (!canWritePrices(context)) {
        throw modelConfigError('MODEL_PRICING_FORBIDDEN', 'forbidden', 'Model pricing write permission is required.');
      }
      projectPrices.set(context.projectId, structuredClone(custom));
      return { ok: true, count: custom.length };
    },
  };
}

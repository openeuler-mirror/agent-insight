import { randomUUID, createHash } from 'node:crypto';
import type { CallContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import { createCredentialCipher } from '../../settings/credential-cipher';
import { createSettingDocument } from '../../settings/adapters/setting-transactions';
import type { TransactionRunner } from '../../storage/interfaces/transactional/session';
import { modelConfigError, modelOutputLimit, registryBaseUrl } from '../model-configuration-input';
import type {
  BoundModelForwarder, ModelCallMetadata, ModelUsage, ModelConfigurationService, ModelConnection,
  ModelGenerationService, ModelRequestForwarder, RuntimeModelSource, ModelPrice, ModelSettings, SearchProvider,
} from '../model-configuration-service';
import { modelPricingView } from '../model-pricing-view';
import { authorizeModelTarget, type ModelHostResolver, type ModelTarget } from '../model-outbound-policy';
import { createTavilySearch } from './tavily';
import { createModelConnectionProbe } from './model-connection-probe';
import type { ModelTransport } from './model-outbound-transport';

interface SavedModel extends Omit<ModelConnection, 'apiKey' | 'headers'> {
  id: string;
  name: string;
  key?: string;
  headerValues?: string;
}

interface Configuration {
  models: SavedModel[];
  active: string | null;
  searchProvider: SearchProvider;
  searchKey?: string;
}


function requireModel(state: Configuration, id: string) {
  const model = state.models.find(item => item.id === id);
  if (!model) throw modelConfigError('MODEL_CONFIGURATION_NOT_FOUND', 'not-found', 'Model configuration not found.');
  return model;
}

function sameProvider(before: SavedModel | undefined, input: ModelConnection) {
  return before?.protocol === input.protocol && before.provider === input.provider;
}

export function createStoredModelConfiguration(runner: TransactionRunner<CallContext>, options: {
  canWritePrices(context: CallContext): boolean;
  canReachPrivateTargets?(context: CallContext): boolean;
  encryptionKey?: string;
  recordUsage?(context: CallContext, data: ModelUsage & {
    operation: string; taskId?: string; attempt: number; modelRevision: string;
  }): void;
  modelTransport?: ModelTransport;
  searchTransport?: typeof fetch;
  resolveModelHost?: ModelHostResolver;
}): ModelConfigurationService & ModelGenerationService & ModelRequestForwarder & BoundModelForwarder & RuntimeModelSource {
  const state = createSettingDocument<Configuration>(runner, 'model-settings', 'principal',
    () => ({ models: [], active: null, searchProvider: 'none' }));
  const prices = createSettingDocument<ModelPrice[]>(runner, 'model-pricing', 'project', () => []);
  const cipher = createCredentialCipher(options.encryptionKey, () => modelConfigError('MODEL_CREDENTIAL_STORAGE_UNAVAILABLE',
    'unavailable', 'Model credential storage is unavailable.'));
  const probe = createModelConnectionProbe(options.modelTransport);
  async function authorizeTarget(context: CallContext, config: ModelConnection): Promise<ModelTarget> {
    return authorizeModelTarget(probe.target(config), {
      allowPrivate: options.canReachPrivateTargets?.(context) ?? false,
      resolveHost: options.resolveModelHost,
    });
  }
  const search = createTavilySearch(options.searchTransport);
  function countHeaders(context: CallContext, id: string, encrypted?: string) {
    try {
      const headers = cipher.reveal<Record<string, string>>(context, id + '/headers', encrypted);
      return headers ? Object.keys(headers).length : 0;
    } catch (error) {
      if (!(error instanceof ApplicationError) || error.definition.code !== 'MODEL_CREDENTIAL_STORAGE_UNAVAILABLE') throw error;
      return undefined;
    }
  }
  function publicSettings(state: Configuration, registryContext?: CallContext): ModelSettings {
    return {
      configs: state.models.map(({ id, name, provider, model, protocol, testTimeoutMs, baseUrl, maxTokens, key, headerValues }) => {
        const endpoint = registryContext ? registryBaseUrl(baseUrl) : undefined;
        const summary = { id, name, provider, model, protocol, testTimeoutMs,
          ...(maxTokens !== undefined && { maxTokens }), credentialConfigured: Boolean(key || headerValues) };
        if (!registryContext) return summary;
        const customHeaderCount = countHeaders(registryContext, id, headerValues);
        return { ...summary, ...(endpoint && { baseUrl: endpoint }), apiKeyConfigured: Boolean(key),
          ...(customHeaderCount !== undefined && { customHeaderCount }) };
      }),
      activeConfigId: state.active, searchProvider: state.searchProvider, searchCredentialConfigured: Boolean(state.searchKey),
    };
  }
  const revision = ({ id, provider, model, protocol, baseUrl, key, headerValues, maxTokens }: SavedModel) =>
    createHash('sha256').update(JSON.stringify({ id, provider, model, protocol, baseUrl, key, headerValues, maxTokens })).digest('hex');
  function revealModel(context: CallContext, model: SavedModel) {
    return {
      ...model, apiKey: cipher.reveal<string>(context, model.id + '/api-key', model.key),
      headers: cipher.reveal<Record<string, string>>(context, model.id + '/headers', model.headerValues),
    };
  }
  function observe(context: CallContext, model: SavedModel, call?: ModelCallMetadata) {
    return (usage: ModelUsage) => {
      call?.onUsage?.(usage);
      options.recordUsage?.(context, { ...usage, operation: call?.operation ?? 'completion',
        taskId: call?.taskId, attempt: call?.attempt ?? 1, modelRevision: revision(model) });
    };
  }
  return {
    async resolveRuntimeModel(context) {
      const current = await state.read(context);
      if (!current.active) return undefined;
      const saved = requireModel(current, current.active);
      const { model, protocol, apiKey, headers } = revealModel(context, saved);
      const target = await authorizeTarget(context, saved);
      const baseURL = target.url.href.slice(0, -(protocol === 'anthropic' ? '/messages' : '/chat/completions').length);
      const output = modelOutputLimit(saved);
      return { revision: revision(saved), model, protocol, baseURL, apiKey, headers,
        ...(output !== undefined && { limit: { context: 65_536, output } }) };
    },
    async bindModel(context, configId) {
      const current = await state.read(context);
      const model = requireModel(current, configId ?? current.active ?? '');
      return { configId: model.id, revision: revision(model) };
    },
    async completeBoundText(context, binding, prompt, options) {
      const current = await state.read(context);
      const model = current.models.find(item => item.id === binding.configId);
      if (!model || revision(model) !== binding.revision || options?.requireActive && current.active !== binding.configId) {
        throw modelConfigError('MODEL_CONFIGURATION_CHANGED', 'conflict', 'The bound model configuration changed.');
      }
      const revealed = revealModel(context, model);
      const target = await authorizeTarget(context, revealed);
      return probe.complete(revealed, prompt, context.signal, { ...options, onUsage: observe(context, model, options) }, target);
    },
    async forwardBoundRequest(context, binding, path, input, options) {
      const model = requireModel(await state.read(context), binding.configId);
      if (revision(model) !== binding.revision) {
        throw modelConfigError('MODEL_CONFIGURATION_CHANGED', 'conflict', 'The bound model configuration changed.');
      }
      const revealed = revealModel(context, model);
      const target = await authorizeTarget(context, revealed);
      return probe.forward(revealed, path, input, context.signal, undefined,
        { ...options, onUsage: observe(context, model, options) }, target);
    },
    async forwardRequest(context, configId, path, input, onComplete, forwardOptions) {
      const model = requireModel(await state.read(context), configId);
      const revealed = revealModel(context, model);
      const target = await authorizeTarget(context, revealed);
      return probe.forward(revealed, path, input, context.signal, onComplete,
        { ...forwardOptions, onUsage: observe(context, model, forwardOptions) }, target);
    },
    async completeText(context, configId, prompt, options) {
      const model = requireModel(await state.read(context), configId);
      const revealed = revealModel(context, model);
      const target = await authorizeTarget(context, revealed);
      return probe.complete(revealed, prompt, context.signal, { ...options, onUsage: observe(context, model, options) }, target);
    },
    async search(context, query) {
      const config = await state.read(context);
      const key = config.searchProvider === 'tavily' ? cipher.reveal<string>(context, 'tavily', config.searchKey) : undefined;
      if (!key) throw modelConfigError('MODEL_WEB_SEARCH_UNAVAILABLE', 'unavailable', 'Configure Tavily before enabling web search.');
      return search(context, query, key);
    },
    async readSettings(context, view) { return publicSettings(await state.read(context), view === 'registry' ? context : undefined); },
    async updateSettings(context, change) {
      if (change.action === 'saveModel') {
        const current = await state.read(context);
        const before = change.configId === undefined ? undefined : requireModel(current, change.configId);
        const baseUrl = change.config.baseUrl ?? (sameProvider(before, change.config) ? before?.baseUrl : undefined);
        await authorizeTarget(context, { ...change.config, baseUrl });
      }
      return publicSettings(await state.update(context, current => {
        if (change.action === 'setSearch') {
          const searchKey = change.apiKey === undefined ? current.searchKey :
            change.apiKey ? cipher.seal(context, 'tavily', change.apiKey) : undefined;
          return { ...current, searchProvider: change.provider, searchKey };
        }
        const before = change.configId === undefined ? undefined : requireModel(current, change.configId);
        if (change.action === 'activateModel') return { ...current, active: change.configId };
        if (change.action === 'deleteModel') {
          const models = current.models.filter(model => model.id !== change.configId);
          return { ...current, models, active: current.active === change.configId ? models[0]?.id ?? null : current.active };
        }
        const config = change.config;
        const { apiKey, headers, name, provider, model: modelName, protocol, testTimeoutMs, maxTokens } = config;
        const id = before?.id ?? randomUUID();
        const baseUrl = config.baseUrl ?? (sameProvider(before, config) ? before?.baseUrl : undefined);
        probe.target({ ...config, baseUrl });
        const retain = sameProvider(before, config) && baseUrl === before?.baseUrl;
        const model: SavedModel = {
          id, name, provider, model: modelName, protocol, testTimeoutMs, baseUrl, maxTokens,
          key: apiKey === undefined ? retain ? before?.key : undefined : apiKey ? cipher.seal(context, id + '/api-key', apiKey) : undefined,
          headerValues: headers === undefined ? retain ? before?.headerValues : undefined :
            headers && Object.keys(headers).length ? cipher.seal(context, id + '/headers', headers) : undefined,
        };
        const models = before ? current.models.map(item => item.id === id ? model : item) : [...current.models, model];
        return { ...current, models, active: current.active ?? id };
      }));
    },
    async testConnection(context, { configId, config }) {
      const before = configId === undefined ? undefined : requireModel(await state.read(context), configId);
      const draft: ModelConnection | undefined = config ?? before;
      if (!draft) throw modelConfigError('MODEL_CONFIGURATION_TARGET_REQUIRED', 'invalid-input', 'Select a model to test.');
      const baseUrl = draft.baseUrl ?? (sameProvider(before, draft) ? before?.baseUrl : undefined);
      const configDraft = { ...draft, baseUrl };
      const authorized = await authorizeTarget(context, configDraft);
      const retain = before && sameProvider(before, draft) && baseUrl === before.baseUrl;
      return probe.test({
        ...configDraft,
        apiKey: draft.apiKey === undefined && retain ? cipher.reveal<string>(context, before.id + '/api-key', before.key) : draft.apiKey,
        headers: draft.headers === undefined && retain ? cipher.reveal<Record<string, string>>(context, before.id + '/headers', before.headerValues) : draft.headers,
      }, context.signal, authorized);
    },
    async readPricing(context) {
      const [current, custom] = await Promise.all([state.read(context), prices.read(context)]);
      return modelPricingView(options.canWritePrices(context), custom, current.models.map(item => item.model));
    },
    async replacePricing(context, custom) {
      if (!options.canWritePrices(context)) {
        throw modelConfigError('MODEL_PRICING_FORBIDDEN', 'forbidden', 'Model pricing write permission is required.');
      }
      await prices.update(context, () => custom);
      return { ok: true, count: custom.length };
    },
  };
}

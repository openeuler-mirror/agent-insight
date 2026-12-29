import { createRequire } from 'node:module';
import { isOpenCodeAgentId } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { access, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { WebSocket } from 'ws';
import type { DevicePlatformReport } from '../../../../../packages/core/foundation/device-management/device-lifecycle-service';
import { findExecutable, findPython, probeCommand } from './environment-probe';
import { personalJiuwenEndpoint } from './native-jiuwen-evaluation';
import { teamCatalog, unavailableTeamCatalog } from './jiuwen-team-catalog';

function maskedOpenCodeConfiguration(value: unknown, key = '', headers = false): boolean {
  if (typeof value === 'string') return value === '***' && (headers || !['prompt', 'description', 'name', 'system'].includes(key));
  return !!value && typeof value === 'object' && Object.entries(value).some(([name, item]) =>
    maskedOpenCodeConfiguration(item, name, headers || name.toLowerCase() === 'headers'));
}

function modelName(value: unknown) {
  if (typeof value === 'string' && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value)) return value.trim() || undefined;
}

function modelNames(names: unknown[]) {
  return [...new Set(names.flatMap(value => modelName(value) ?? []))].sort();
}

const selectionUnavailable = 'DEVICE_HARBOR_AGENT_OR_MODEL_UNAVAILABLE';
const harborModelOverridden = () => Boolean(process.env.HARBOR_MODEL_API_KEY_NAME || process.env.INSIGHT_HARBOR_MODEL_CONFIG);

// OpenCode standalone probes share a local SQLite database, even with separate configuration directories.
const openCodeProbes = new Map<string, Promise<void>>();

async function queryOpenCodeData(binary: string, args: string[], signal?: AbortSignal, isolated?: { cwd: string; env: NodeJS.ProcessEnv }): Promise<unknown[] | undefined> {
  const previous = openCodeProbes.get(binary) ?? Promise.resolve();
  const probe = previous.then(() => {
    signal?.throwIfAborted();
    return readOpenCodeData(binary, args, signal, isolated);
  });
  const settled = probe.then(() => {}, () => {});
  openCodeProbes.set(binary, settled);
  try {
    return await probe;
  } finally {
    if (openCodeProbes.get(binary) === settled) openCodeProbes.delete(binary);
  }
}

async function readOpenCodeData(binary: string, args: string[], signal?: AbortSignal, isolated?: { cwd: string; env: NodeJS.ProcessEnv }): Promise<unknown[] | undefined> {
  const options = {
    cwd: process.env.DEVICE_OPENCODE_WORKING_DIRECTORY,
    maxBuffer: 8 * 1024 * 1024, timeout: 15_000, signal,
    env: { ...process.env, OPENCODE_CONFIG: process.env.DEVICE_OPENCODE_CONFIG ?? process.env.OPENCODE_CONFIG,
      OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_AUTOUPDATE: '1' },
    ...isolated,
  };
  const globalFlag = ['--standalone', ...args];
  const invocations = args[0] === 'api' ? [['api', '--standalone', ...args.slice(1)], globalFlag]
    : args[0] === 'debug' ? [[...args, '--standalone'], globalFlag] : [globalFlag];
  async function readCatalog(invocation: string[]) {
    const output = await probeCommand(binary, invocation, options);
    signal?.throwIfAborted();
    if (!output) return;
    try {
      const response: unknown = JSON.parse(output);
      const data = response && typeof response === 'object' && 'data' in response ? response.data : response;
      if (Array.isArray(data)) return data;
    } catch { /* An unreadable catalog is unavailable. */ }
  }
  for (const invocation of invocations) {
    const data = await readCatalog(invocation);
    if (!data) continue;
    if (data.length || options.env.OPENCODE_CONFIG || args[0] !== 'api' ||
        (args[1] !== 'model.list' && args[1] !== 'agent.list')) return data;
    // A fresh OpenCode server can return its catalog before plugins are ready.
    // The models command waits for the device's default server to finish loading them.
    if (await probeCommand(binary, ['models'], options) === undefined) return data;
    return await readCatalog(args) ?? data;
  }
}

async function openCodeData(binary: string, args: string[], signal?: AbortSignal, required = false): Promise<unknown[]> {
  const data = await queryOpenCodeData(binary, args, signal);
  if (!data && required) throw new Error('DEVICE_HARBOR_OPENCODE_MODEL_UNAVAILABLE');
  return data ?? [];
}

type OpenCodeModel = { providerID: string; id: string; enabled: true; package: string;
  settings?: Record<string, unknown>; name?: unknown; limit?: unknown; capabilities?: unknown; compatibility?: unknown; headers?: unknown;
  credentialVariables?: string[] };
function openCodeModel(row: unknown): row is OpenCodeModel {
  if (!row || typeof row !== 'object') return false;
  const model = row as Partial<OpenCodeModel>;
  return model.enabled === true && typeof model.providerID === 'string' && /^[a-zA-Z0-9_.-]+$/.test(model.providerID) &&
    typeof model.id === 'string' && /^\S+$/.test(model.id) && typeof model.package === 'string' && model.package.startsWith('@opencode/ai/providers/');
}

function openCodeModelId(model: OpenCodeModel) {
  return model.providerID + '/' + model.id;
}

async function openCodeModelCatalog(binary: string, signal?: AbortSignal, entries?: unknown[]) {
  const catalog = await openCodeData(binary, ['api', 'model.list'], signal);
  if (catalog.length) return catalog.filter(openCodeModel);
  const sources = entries ?? await openCodeData(binary, ['api', 'config.get'], signal);
  const config = sources.reduce<OpenCodeSettings>((combined, entry) =>
    openCodeObject(entry) && entry.type === 'document' && openCodeObject(entry.info)
      ? mergeOpenCodeSettings(combined, entry.info) : combined, {});
  const configured: OpenCodeModel[] = [];
  if (!openCodeObject(config.providers)) return configured;
  for (const [providerID, provider] of Object.entries(config.providers)) {
    if (!openCodeObject(provider) || provider.disabled || provider.enabled === false || !openCodeObject(provider.models)) continue;
    if (provider.settings !== undefined && !openCodeObject(provider.settings)) continue;
    const credentialVariables = Array.isArray(provider.env)
      ? provider.env.filter((name): name is string => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
      : undefined;
    for (const [id, model] of Object.entries(provider.models)) {
      if (!openCodeObject(model) || model.disabled || model.enabled === false) continue;
      const row = { ...model, providerID, id, enabled: true, package: provider.package,
        settings: provider.settings, credentialVariables };
      if (openCodeModel(row)) configured.push(row);
    }
  }
  return configured;
}

type OpenCodeAgent = { id: string; description?: string; system?: string; mode: 'all' | 'primary';
  disabled?: boolean; hidden?: boolean; request?: unknown; color?: string; steps?: number };

function openCodeAgent(value: unknown): value is OpenCodeAgent {
  if (!value || typeof value !== 'object') return false;
  const agent = value as Partial<OpenCodeAgent>;
  return typeof agent.id === 'string' && isOpenCodeAgentId(agent.id) &&
    (agent.mode === 'all' || agent.mode === 'primary') && !agent.disabled;
}

async function openCodeAgentCatalog(binary: string, signal?: AbortSignal) {
  const catalog = await queryOpenCodeData(binary, ['api', 'agent.list'], signal);
  // Some standalone servers return an empty location catalog even though the CLI can run agents there.
  const debug = catalog?.length ? undefined : await queryOpenCodeData(binary, ['debug', 'agents'], signal);
  return debug?.length ? debug : catalog;
}

async function openCodeAgents(binary: string, signal?: AbortSignal, includeHidden = false) {
  return (await openCodeAgentCatalog(binary, signal))?.filter(openCodeAgent).filter(agent => includeHidden || !agent.hidden);
}

function unmodifiedBuiltIn(entries: unknown[], id: string) {
  let readable = false;
  for (const row of entries) {
    if (!openCodeObject(row)) return false;
    if (row.type === 'directory') continue;
    if (row.type !== 'document' || !openCodeObject(row.info)) return false;
    readable = true;
    for (const settings of [row.info.agent, row.info.agents]) {
      if (settings !== undefined && (!openCodeObject(settings) || Object.hasOwn(settings, id))) return false;
    }
  }
  return readable;
}

export async function resolveOpenCodeAgent(binary: string | undefined, id: string, signal: AbortSignal) {
  if (!binary) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  const catalog = await openCodeAgentCatalog(binary, signal);
  // Discovery also offers build on v2 devices with an empty catalog. Preserve --agent and check the resulting trace.
  if (id === 'build' && catalog?.length === 0) {
    const version = await probeCommand(binary, ['--version'], { signal });
    if (/^(?:opencode\s+)?v?2\./i.test(version ?? '') &&
        unmodifiedBuiltIn(await openCodeData(binary, ['api', 'config.get'], signal), id)) return JSON.stringify({ mode: 'primary' });
  }
  const agent = catalog?.filter(openCodeAgent).find(row => row.id === id && !row.hidden);
  if (!agent) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  const definition = JSON.stringify(openCodeAgentDefinition(agent));
  if (Buffer.byteLength(definition) > 32 * 1024) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  return definition;
}

function openCodeAgentDefinition({ system, description, mode, request, color, steps }: OpenCodeAgent) {
  return { system, description, mode, request, color, steps };
}

export async function resolveHarborOpenCodeModel(binary: string | undefined, model: string, signal: AbortSignal,
  { verifyCatalog = false, entries }: { verifyCatalog?: boolean; entries?: unknown[] } = {}) {
  const missing = () => new Error('DEVICE_HARBOR_OPENCODE_MODEL_UNAVAILABLE');
  if (!binary) throw missing();
  const catalog = await openCodeModelCatalog(binary, signal, entries);
  const row = catalog.find(item => openCodeModelId(item) === model);
  if (!row) throw verifyCatalog ? new Error(selectionUnavailable) : missing();
  return openCodeConnectionResolver(binary, signal)(row);
}

function openCodeConnectionResolver(binary: string, signal?: AbortSignal) {
  let providerList: Promise<{ id?: string; integrationID?: string }[]> | undefined;
  const integrations = new Map<string, Promise<unknown[]>>();
  return async (row: OpenCodeModel) => {
    if (maskedOpenCodeConfiguration({ settings: row.settings, headers: row.headers })) throw missing();
    const { apiKey: configuredKey, baseURL: configuredUrl, ...settings } = row.settings ?? {};
    function missing() { return new Error('DEVICE_HARBOR_OPENCODE_MODEL_UNAVAILABLE'); }
    function resolveVariable(value: unknown) {
      const variable = typeof value === 'string' && /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value);
      if (!variable) return value;
      const resolved = process.env[variable[1]];
      if (!resolved) throw missing();
      return resolved;
    }
    let apiKey = resolveVariable(configuredKey);
    const baseURL = resolveVariable(configuredUrl);
    apiKey ??= row.credentialVariables?.map(name => process.env[name]).find(value => value?.trim());
    if (apiKey === undefined) {
      const providers = await (providerList ??= openCodeData(binary, ['api', 'provider.list'], signal, true) as
        Promise<{ id?: string; integrationID?: string }[]>);
      // Standalone OpenCode can return an empty catalog while auth export can still read its built-in integration.
      const builtInIntegration = !providers.length && row.package === '@opencode/ai/providers/' + row.providerID
        ? row.providerID : undefined;
      const integration = providers.find(item => item?.id === row.providerID)?.integrationID ?? builtInIntegration;
      if (integration && /^[a-zA-Z0-9_.-]{1,128}$/.test(integration)) {
        if (!integrations.has(integration)) integrations.set(integration, openCodeData(binary, ['auth', 'export', integration], signal, true));
        const auth = await integrations.get(integration)! as
          { integrationID?: string; active?: boolean; value?: { type?: string; key?: string } }[];
        const active = auth.find(item => item?.active === true && item.integrationID === integration);
        if (active) {
          if (active.value?.type !== 'key' || typeof active.value.key !== 'string') throw missing();
          apiKey = active.value.key;
        }
      }
    }
    if (apiKey === undefined && row.credentialVariables?.length) throw missing();
    if (apiKey !== undefined && (typeof apiKey !== 'string' || !apiKey.trim() || /^\*+$/.test(apiKey))) throw missing();
    if (baseURL !== undefined) {
      if (typeof baseURL !== 'string') throw missing();
      const url = URL.canParse(baseURL) ? new URL(baseURL) : undefined;
      if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw missing();
    }
    const { name, limit, capabilities, compatibility, headers } = row;
    return { apiKey, baseURL, config: JSON.stringify({ agent: 'opencode-v2', model: openCodeModelId(row),
      provider: { package: row.package, settings, models: { [row.id]: { name, limit, capabilities, compatibility, headers } } } }) };
  };
}

type OpenCodeSettings = Record<string, unknown>;
function openCodeObject(value: unknown): value is OpenCodeSettings {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function mergeOpenCodeSettings(config: OpenCodeSettings, source: OpenCodeSettings): OpenCodeSettings {
  return { ...config, ...Object.fromEntries(Object.entries(source).map(([name, value]) => {
    const existing = config[name];
    return [name, openCodeObject(existing) && openCodeObject(value) ? mergeOpenCodeSettings(existing, value) : value];
  })) };
}

export async function readOpenCodeSkillProfile(binary: string, agent: string, signal?: AbortSignal) {
  const [entries, catalog] = await Promise.all([
    openCodeData(binary, ['api', 'config.get'], signal),
    openCodeAgentCatalog(binary, signal),
  ]);
  const definition = catalog?.filter(openCodeAgent).find(item => item.id === agent && !item.hidden);
  if (!entries.length || (!definition && (catalog?.length !== 0 || (agent !== 'build' && agent !== 'plan') ||
      !unmodifiedBuiltIn(entries, agent)))) return;
  const directories: string[] = [];
  let config: OpenCodeSettings = {};
  for (const entry of entries) {
    if (openCodeObject(entry) && entry.type === 'directory' && typeof entry.path === 'string') directories.push(entry.path);
    if (openCodeObject(entry) && entry.type === 'document' && openCodeObject(entry.info)) {
      config = mergeOpenCodeSettings(config, entry.info);
      if (typeof entry.path === 'string') directories.push(dirname(entry.path));
    }
  }
  const collectors = [...new Set(directories)].map(directory => join(directory, 'plugins', 'opencode-collector.js'));
  const installed = await Promise.all(collectors.map(file => access(file).then(() => file, () => undefined)));
  const collector = installed.find(file => !!file);
  if (!collector || maskedOpenCodeConfiguration(config.providers)) return;
  return { collector, providers: config.providers, model: config.model, agent: definition && openCodeAgentDefinition(definition) };
}

export async function checkOpenCodeSkillIsolation(binary: string, root: string, cwd: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const entries = await queryOpenCodeData(binary, ['api', 'config.get'], signal, { cwd, env });
  const within = (path: unknown) => typeof path === 'string' && isAbsolute(path) &&
    (path === root || !isAbsolute(relative(root, path)) && !/^\.\.(?:[\\/]|$)/.test(relative(root, path)));
  return Boolean(entries?.length && entries.every(entry => openCodeObject(entry) &&
    (entry.type === 'document' || entry.type === 'directory') &&
    (entry.path === undefined || within(entry.path)) && (!openCodeObject(entry.info) ||
      entry.info.skills === undefined || Array.isArray(entry.info.skills) && entry.info.skills.every(within))));
}

function openCodeProfileUnavailable() {
  return new Error('DEVICE_HARBOR_OPENCODE_PROFILE_UNAVAILABLE');
}

async function readMountedOpenCodeProfile(binary: string, agents: OpenCodeAgent[] | undefined, entries: unknown[], signal?: AbortSignal) {
  const cwd = await realpath(process.env.DEVICE_OPENCODE_WORKING_DIRECTORY || process.cwd());
  const output = await probeCommand(binary, ['--version'], { cwd, signal });
  signal?.throwIfAborted();
  const version = output?.replace(/^opencode\s+/i, '').replace(/^v/, '');
  if (!version || !/^2\.\d+\.\d+(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?$/.test(version) || !entries.length) {
    throw openCodeProfileUnavailable();
  }
  const definitions = Object.fromEntries((agents ?? []).map(item => [item.id, openCodeAgentDefinition(item)]));
  const directories: string[] = [];
  const documents: { info: OpenCodeSettings; origin: string }[] = [];
  for (const entry of entries) {
    if (openCodeObject(entry) && entry.type === 'directory' && typeof entry.path === 'string') {
      directories.push(resolve(cwd, entry.path));
    } else if (openCodeObject(entry) && entry.type === 'document' && openCodeObject(entry.info)) {
      documents.push({ info: entry.info, origin: typeof entry.path === 'string' ? dirname(resolve(cwd, entry.path)) : cwd });
    } else throw openCodeProfileUnavailable();
  }
  const config = documents.reduce<OpenCodeSettings>((combined, { info }) => mergeOpenCodeSettings(combined, info), {});
  const fields = ['agents', 'commands', 'permissions', 'instructions', 'skills', 'references', 'mcp', 'websearch', 'policies'];
  const settings = Object.fromEntries(fields.filter(key => Object.hasOwn(config, key)).map(key => [key, config[key]]));
  const plugins = new Map<string, unknown>();
  const mcpOrigins: Record<string, string> = Object.create(null);
  for (const { info, origin } of documents) {
    for (const plugin of Array.isArray(info.plugins) ? info.plugins : []) {
      const spec = typeof plugin === 'string' ? plugin : plugin?.package;
      if (typeof spec !== 'string') throw openCodeProfileUnavailable();
      if (/(?:Witty-Skill-Insight|agent-insight-ras)/i.test(spec)) continue;
      const path = spec.startsWith('.') ? resolve(origin, spec) : spec;
      plugins.set(path, typeof plugin === 'string' ? path : { ...plugin, package: path });
    }
    if (openCodeObject(info.mcp) && openCodeObject(info.mcp.servers)) {
      for (const name of Object.keys(info.mcp.servers)) mcpOrigins[name] = origin;
    }
  }
  for (const key of ['skills', 'instructions']) {
    const values = documents.flatMap(({ info }) => Array.isArray(info[key]) ? info[key] : []);
    if (values.length) settings[key] = [...new Set(values)];
  }
  if (maskedOpenCodeConfiguration(settings) || maskedOpenCodeConfiguration([...plugins.values()])) throw openCodeProfileUnavailable();
  const profile = { settings, plugins: [...plugins.values()], directories, mcpOrigins, cwd };
  const executable = await realpath(binary);
  return (agent: string) => {
    if (!agents?.some(item => item.id === agent && !item.hidden)) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
    const adapter = { agent, version, definition: definitions[agent], definitions };
    const descriptor = { executable, agent, version, profile };
    if (Buffer.byteLength(JSON.stringify(adapter)) > 96 * 1024 || Buffer.byteLength(JSON.stringify(descriptor)) > 8 * 1024 * 1024) {
      throw openCodeProfileUnavailable();
    }
    return { adapter, descriptor };
  };
}

export async function resolveMountedHarborOpenCode(binary: string | undefined, agent: string, model: string, signal: AbortSignal,
  { verifyCatalog = false } = {}) {
  if (!binary) throw openCodeProfileUnavailable();
  const [agents, entries] = await Promise.all([
    openCodeAgents(binary, signal, true), openCodeData(binary, ['api', 'config.get'], signal),
  ]);
  const [selectAgent, connection] = await Promise.all([
    readMountedOpenCodeProfile(binary, agents, entries, signal),
    resolveHarborOpenCodeModel(binary, model, signal, { verifyCatalog, entries }),
  ]);
  return { connection, ...selectAgent(agent) };
}
export async function checkHarborOpenCodeSelection(binary: string | undefined, configuredModel: string | undefined,
  agent: string, model: string, signal: AbortSignal) {
  if (!binary || configuredModel && !modelNames([configuredModel]).includes(model)) throw new Error(selectionUnavailable);
  await resolveMountedHarborOpenCode(binary, agent.replace(/^opencode-host\./, ''), model, signal, { verifyCatalog: !configuredModel });
}

async function xiaoOPlatform(script?: string, signal?: AbortSignal): Promise<DevicePlatformReport[number] | undefined> {
  const binary = await findExecutable('xiaoo');
  if (!binary) return;
  const [version, python] = await Promise.all([probeCommand(binary, ['--cli', '--version'], { signal }), script && findPython(11)]);
  if (!version || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) return;
  const platform = { id: 'xiaoo', version } as const;
  if (!script || !python) return platform;
  const output = await probeCommand(python, [join(dirname(script), 'benchmark.py'), 'xiaoo-model'], { signal });
  if (!output) return platform;
  try {
    const models = modelNames([JSON.parse(output).model]);
    return { ...platform, models };
  } catch { return platform; }
}

export async function checkHarborXiaoOSelection(script: string, model: string, signal: AbortSignal) {
  const platform = await xiaoOPlatform(script, signal);
  if (!platform?.models?.includes(model)) throw new Error(selectionUnavailable);
}

type JiuwenModel = { model_name?: unknown; api_base?: unknown; api_key?: unknown; model_provider?: unknown; read_only?: unknown };
const jiuwenApiFormats = new Map([['openai', 'openai_chat_completions'], ['anthropic', 'anthropic_messages']]);

function personalJiuwenCatalog(signal?: AbortSignal) {
  signal?.throwIfAborted();
  const url = personalJiuwenEndpoint();
  if (!url) return Promise.resolve<JiuwenModel[]>([]);
  return new Promise<JiuwenModel[]>((resolve, reject) => {
    const socket = new WebSocket(url, { handshakeTimeout: 3500, maxPayload: 128 * 1024 });
    let settled = false;
    const finish = (models: JiuwenModel[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      socket.terminate();
      if (signal?.aborted) reject(signal.reason);
      else resolve(models);
    };
    const abort = () => finish([]);
    const timeout = setTimeout(() => finish([]), 3500);
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('error', () => finish([]));
    socket.once('close', () => finish([]));
    socket.once('open', () => socket.send(JSON.stringify({ type: 'req', id: 'catalog', method: 'models.list', params: {} })));
    socket.on('message', raw => {
      try {
        const data = JSON.parse(raw.toString());
        if (data?.id !== 'catalog') return;
        finish(data.ok && Array.isArray(data.payload?.models) ? data.payload.models : []);
      } catch { /* Ignore unrelated or malformed gateway events. */ }
    });
  });
}

async function personalJiuwenModelChoices(signal?: AbortSignal) {
  const choices = new Map<string, JiuwenModel | null>();
  for (const row of await personalJiuwenCatalog(signal)) {
    const name = modelName(row?.model_name);
    if (name) choices.set(name, choices.has(name) ? null : row);
  }
  return choices;
}

async function personalJiuwenModels() {
  return [...await personalJiuwenModelChoices()].flatMap(([name, choice]) => choice ? [name] : []).sort();
}

export async function resolveHarborJiuwenModel(model: string, signal: AbortSignal, { verifyCatalog = false } = {}) {
  const overridden = harborModelOverridden();
  if (overridden && !verifyCatalog) return;
  const choice = (await personalJiuwenModelChoices(signal)).get(model);
  const missing = () => new Error('DEVICE_HARBOR_JIUWEN_MODEL_UNAVAILABLE');
  if (!choice) throw verifyCatalog ? new Error(selectionUnavailable) : missing();
  if (overridden) return;
  const { api_base: baseURL, api_key: apiKey, model_provider: provider, read_only: readOnly } = choice;
  if (readOnly || typeof apiKey !== 'string' || !apiKey.trim() || /^(?:\*+|exec:|\$\{)/.test(apiKey)) throw missing();
  const apiFormat = typeof provider === 'string' ? jiuwenApiFormats.get(provider.toLowerCase()) : undefined;
  const url = typeof baseURL === 'string' && URL.canParse(baseURL) ? new URL(baseURL) : undefined;
  if (typeof baseURL !== 'string' || !apiFormat || !url || !['http:', 'https:'].includes(url.protocol) ||
      url.username || url.password || url.hash) throw missing();
  return { apiKey, baseURL, config: JSON.stringify({ agent: 'jiuwenswarm', model, apiFormat }) };
}

export async function checkHarborEnterpriseSelection(script: string, agent: string, model: string, signal: AbortSignal) {
  const selected = agent === 'jiuwenswarm-enterprise' ? process.env.INSIGHT_HARBOR_ENTERPRISE_AGENT : agent;
  if (!selected || !/^jiuwen-ee-[0-9a-f]{32}$/.test(selected)) throw new Error(selectionUnavailable);
  const output = await probeCommand(process.execPath, ['-e', `
    const { enterpriseWs } = require(process.argv[1]);
    enterpriseWs.modelsFor(process.argv[2]).then(models => {
      process.stdout.write(JSON.stringify(models));
    }).catch(() => { process.exitCode = 1; });
  `, join(dirname(script), 'enterprise-control.cjs'), selected], { signal, timeout: 8000 });
  if (output) {
    try {
      const models: unknown = JSON.parse(output);
      if (Array.isArray(models) && modelNames(models).includes(model)) return;
    } catch { /* An unreadable catalog is unavailable. */ }
  }
  throw new Error(selectionUnavailable);
}

async function enterpriseJiuwenAgents(script: string | undefined, previous: DevicePlatformReport, signal?: AbortSignal) {
  if (!script) return [];
  const config = process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG ??
    join(process.env.AGENT_INSIGHT_HOME || join(homedir(), '.agent-insight'), 'client', 'jiuwen-enterprise.json');
  if (!await access(config).then(() => true, () => false)) return [];
  const output = await probeCommand(process.execPath, ['-e', `
    const { enterpriseWs } = require(process.argv[1]);
    enterpriseWs.refresh().then(catalog => {
      process.stdout.write(JSON.stringify(catalog?.agentCatalog.filter(row => row.ready) ?? []));
    }).catch(() => { process.exitCode = 1; });
  `, join(dirname(script), 'enterprise-control.cjs')], { signal, timeout: 15_000 });
  if (!output) return [];
  try {
    const entries = JSON.parse(output) as { id: string; label?: string; models: unknown[]; traceAgentName?: string }[];
    const authorized = entries.filter(row => /^jiuwen-ee-[0-9a-f]{32}$/.test(row.id))
      .slice(0, 32).map(row => ({
        id: row.id,
        label: row.label?.replace(/ · JiuwenSwarm Enterprise$/, '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 256) || row.id,
        models: modelNames(row.models),
        ...(row.traceAgentName && row.traceAgentName.length <= 128 && !/[\x00-\x1f\x7f]/.test(row.traceAgentName) &&
          { traceAgentName: row.traceAgentName }),
      }));
    const load = createRequire(resolve(script));
    let enterpriseWs;
    try { ({ enterpriseWs } = load(resolve(dirname(script), 'enterprise-control.cjs'))); }
    catch { return authorized; }
    // The ID binds origin, user, cluster, group and bot. Only the immediately preceding
    // authorized report can supply cached rows, so disappearing identities lose their cache.
    const prior = previous.find(p => p.id === 'openjiuwen')?.evaluationAgents;
    let available = 24000;
    const result: NonNullable<DevicePlatformReport[number]['evaluationAgents']> = [];
    for (let start = 0; start < authorized.length; start += 4) {
      const batch = authorized.slice(start, start + 4);
      const catalogs = await Promise.all(batch.map(async row => {
        try {
          const destination = await enterpriseWs.resolve(row.id);
          const timeout = AbortSignal.timeout(15_000);
          return await teamCatalog(destination, signal ? AbortSignal.any([signal, timeout]) : timeout,
            { previous: prior?.find(agent => agent.id === row.id) });
        } catch {
          // A failed authorization lookup must not reuse a previously authorized directory.
          process.stderr.write('JIUWEN_TEAM_CATALOG resolve=failed\n');
          return unavailableTeamCatalog();
        }
      }));
      for (const [i, catalog] of catalogs.entries()) {
        const bytes = Buffer.byteLength(JSON.stringify(catalog));
        if (bytes <= available) {
          available -= bytes;
          result.push({ ...batch[i], ...catalog });
        } else {
          result.push({ ...batch[i], ...unavailableTeamCatalog() });
        }
      }
    }
    return result;
  } catch { return []; }
}

async function openCodePlatform(binary: string, configuredModel?: string): Promise<DevicePlatformReport[number]> {
  const [agents, entries] = await Promise.all([
    openCodeAgents(binary, undefined, true), openCodeData(binary, ['api', 'config.get']),
  ]);
  const catalog = await openCodeModelCatalog(binary, undefined, entries);
  const models = modelNames(configuredModel ? [configuredModel] : catalog.map(openCodeModelId));
  const targets = [...new Set(agents?.filter(agent => !agent.hidden).map(agent => agent.id))].slice(0, 32)
    .map(id => ({ id, label: id, models: [] as string[] }));
  const version = !agents && configuredModel ? await probeCommand(binary, ['--version']) : undefined;
  const defaultAvailable = models.length && (agents || /^(?:opencode\s+)?v?2\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/i.test(version ?? ''));
  const platform: DevicePlatformReport[number] = { id: 'opencode', models,
    ...(targets.length ? { benchmarkAgents: [] } : {}),
    ...(targets.length || !defaultAvailable ? { evaluationAgents: targets } : {}) };
  if (!targets.length || !models.length) return platform;

  const signal = AbortSignal.timeout(15_000);
  const selectAgent = await readMountedOpenCodeProfile(binary, agents, entries, signal).catch(() => undefined);
  if (!selectAgent) return platform;
  const harborAgents = targets.filter(({ id }) => {
    try {
      return Boolean(selectAgent(id));
    } catch {
      return false;
    }
  });
  if (!harborAgents.length) return platform;

  const connect = openCodeConnectionResolver(binary, signal);
  const harborModels: string[] = [];
  const selected = new Set(models);
  const rows = catalog.filter(row => selected.has(openCodeModelId(row))).slice(0, 256);
  let bytes = 0;
  for (const row of rows) {
    if (signal.aborted) break;
    const model = openCodeModelId(row);
    if (harborModels.includes(model) || !await connect(row).catch(() => undefined)) continue;
    bytes += (Buffer.byteLength(JSON.stringify(model)) + 1) * harborAgents.length;
    if (bytes > 20 * 1024) break;
    harborModels.push(model);
  }
  if (harborModels.length) platform.benchmarkAgents = harborAgents.map(({ id }) => ({ id, models: harborModels }));
  return platform;
}

export async function detectDevicePlatforms(openCode: string | undefined, configuredModel: string | undefined, script?: string,
  previous: DevicePlatformReport = [], signal?: AbortSignal): Promise<DevicePlatformReport> {
  const [opencode, xiaoO, personal, enterprise] = await Promise.all([
    openCode ? openCodePlatform(openCode, configuredModel) : undefined,
    xiaoOPlatform(script), personalJiuwenModels(), enterpriseJiuwenAgents(script, previous, signal),
  ]);
  // A device that still needs to bootstrap Python can defer the check to Harbor preparation.
  const python = personal.length && script ? await findPython(11, process.env.DEVICE_HARBOR_PYTHON) : undefined;
  const personalBenchmark = !python || !script || Boolean(await probeCommand(python, [script, 'check-agent', 'jiuwenswarm', '--', personal[0]], {
    timeout: 20_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  }));
  const models = modelNames([...personal, ...enterprise.flatMap(agent => agent.models)]);
  const jiuwenAgents = [...(personal.length ? [{ id: 'jiuwenswarm', label: 'jiuwenswarm', models: personal }] : []), ...enterprise];
  const platforms: DevicePlatformReport = [
    ...(opencode ? [opencode] : []),
    ...(xiaoO ? [xiaoO] : []),
    ...(models.length ? [{ id: 'openjiuwen' as const, models, evaluationAgents: jiuwenAgents }] : []),
  ];
  // The control channel limits each frame to 128 KiB.
  for (const platform of platforms) {
    let size = 0;
    if (platform.models) platform.models = platform.models.filter(name => {
      size += Buffer.byteLength(JSON.stringify(name)) + 1;
      return size <= 24 * 1024;
    });
    let agentsSize = 0;
    for (const agent of platform.evaluationAgents ?? []) {
      agent.models = agent.models.filter(model => {
        agentsSize += Buffer.byteLength(JSON.stringify(model)) + 1;
        return agentsSize <= 20 * 1024 && platform.models?.includes(model);
      }).slice(0, 256);
    }
    if (platform.id === 'openjiuwen') platform.benchmarkAgents = platform.evaluationAgents
      ?.filter(agent => agent.models.length && (agent.id !== 'jiuwenswarm' || personalBenchmark))
      .map(({ id, models }) => ({ id, models }));
  }
  return platforms;
}

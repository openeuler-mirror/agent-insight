import { isOpenCodeAgentId } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { access, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { WebSocket } from 'ws';
import type { DevicePlatformReport } from '../../../../../packages/core/foundation/device-management/device-lifecycle-service';
import { findExecutable, findPython, probeCommand } from './environment-probe';
import { personalJiuwenEndpoint } from './native-jiuwen-evaluation';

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

async function queryOpenCodeData(binary: string, args: string[], signal?: AbortSignal, isolated?: { cwd: string; env: NodeJS.ProcessEnv }): Promise<unknown[] | undefined> {
  const options = {
    cwd: process.env.DEVICE_OPENCODE_WORKING_DIRECTORY,
    maxBuffer: 8 * 1024 * 1024, timeout: 15_000, signal,
    env: { ...process.env, OPENCODE_CONFIG: process.env.DEVICE_OPENCODE_CONFIG ?? process.env.OPENCODE_CONFIG,
      OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_AUTOUPDATE: '1' },
    ...isolated,
  };
  const globalFlag = ['--standalone', ...args];
  const invocations = args[0] === 'api' ? [['api', '--standalone', ...args.slice(1)], globalFlag] : [globalFlag];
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
  settings?: Record<string, unknown>; name?: unknown; limit?: unknown; capabilities?: unknown; compatibility?: unknown; headers?: unknown };
function openCodeModel(row: unknown): row is OpenCodeModel {
  if (!row || typeof row !== 'object') return false;
  const model = row as Partial<OpenCodeModel>;
  return model.enabled === true && typeof model.providerID === 'string' && /^[a-zA-Z0-9_.-]+$/.test(model.providerID) &&
    typeof model.id === 'string' && /^\S+$/.test(model.id) && typeof model.package === 'string' && model.package.startsWith('@opencode/ai/providers/');
}

async function openCodeModels(binary: string, model?: string) {
  if (model) return modelNames([model]);
  const catalog = await openCodeData(binary, ['api', 'model.list']);
  return modelNames(catalog.filter(openCodeModel).map(row => row.providerID + '/' + row.id));
}

type OpenCodeAgent = { id: string; description?: string; system?: string; mode: 'all' | 'primary';
  disabled?: boolean; hidden?: boolean; request?: unknown; color?: string; steps?: number };

function openCodeAgent(value: unknown): value is OpenCodeAgent {
  if (!value || typeof value !== 'object') return false;
  const agent = value as Partial<OpenCodeAgent>;
  return typeof agent.id === 'string' && isOpenCodeAgentId(agent.id) &&
    (agent.mode === 'all' || agent.mode === 'primary') && !agent.disabled;
}

async function openCodeAgents(binary: string, signal?: AbortSignal, includeHidden = false) {
  return (await queryOpenCodeData(binary, ['api', 'agent.list'], signal))?.filter(openCodeAgent)
    .filter(agent => includeHidden || !agent.hidden);
}

export async function resolveOpenCodeAgent(binary: string | undefined, id: string, signal: AbortSignal) {
  const agent = binary && (await openCodeAgents(binary, signal))?.find(row => row.id === id);
  if (!agent) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  const definition = JSON.stringify(openCodeAgentDefinition(agent));
  if (Buffer.byteLength(definition) > 32 * 1024) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  return definition;
}

function openCodeAgentDefinition({ system, description, mode, request, color, steps }: OpenCodeAgent) {
  return { system, description, mode, request, color, steps };
}

export async function resolveHarborOpenCodeModel(binary: string | undefined, model: string, signal: AbortSignal,
  { mounted = false, verifyCatalog = false } = {}) {
  const overridden = !mounted && harborModelOverridden();
  if (overridden && !verifyCatalog) return;
  const missing = () => new Error('DEVICE_HARBOR_OPENCODE_MODEL_UNAVAILABLE');
  if (!binary) throw missing();
  const catalog = await openCodeData(binary, ['api', 'model.list'], signal);
  const row = catalog.filter(openCodeModel).find(item => item.providerID + '/' + item.id === model);
  if (!row) throw verifyCatalog ? new Error(selectionUnavailable) : missing();
  if (overridden) return;
  if (maskedOpenCodeConfiguration({ settings: row.settings, headers: row.headers })) throw missing();
  const { apiKey: configuredKey, baseURL, ...settings } = row.settings ?? {};
  let apiKey = configuredKey;
  if (apiKey === undefined) {
    const providers = await openCodeData(binary, ['api', 'provider.list'], signal, true) as { id?: string; integrationID?: string }[];
    const integration = providers.find(item => item?.id === row.providerID)?.integrationID;
    if (integration && /^[a-zA-Z0-9_.-]{1,128}$/.test(integration)) {
      const auth = await openCodeData(binary, ['auth', 'export', integration], signal, true) as
        { integrationID?: string; active?: boolean; value?: { type?: string; key?: string } }[];
      const active = auth.find(item => item?.active === true && item.integrationID === integration);
      if (active) {
        if (active.value?.type !== 'key' || typeof active.value.key !== 'string') throw missing();
        apiKey = active.value.key;
      }
    }
  }
  if (apiKey !== undefined && (typeof apiKey !== 'string' || !apiKey.trim() || /^\*+$/.test(apiKey))) throw missing();
  if (baseURL !== undefined) {
    if (typeof baseURL !== 'string') throw missing();
    const url = URL.canParse(baseURL) ? new URL(baseURL) : undefined;
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw missing();
  }
  const { name, limit, capabilities, compatibility, headers } = row;
  return { apiKey, baseURL, config: JSON.stringify({ agent: 'opencode-v2', model,
    provider: { package: row.package, settings, models: { [row.id]: { name, limit, capabilities, compatibility, headers } } } }) };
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
  const [entries, agents] = await Promise.all([
    openCodeData(binary, ['api', 'config.get'], signal),
    openCodeAgents(binary, signal),
  ]);
  const definition = agents?.find(item => item.id === agent);
  if ((!definition && agent !== 'build' && agent !== 'plan') || !entries.length) return;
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

export async function resolveMountedHarborOpenCode(binary: string | undefined, agent: string, model: string, signal: AbortSignal,
  { verifyCatalog = false } = {}) {
  const unavailable = () => new Error('DEVICE_HARBOR_OPENCODE_PROFILE_UNAVAILABLE');
  if (!binary) throw unavailable();
  const cwd = await realpath(process.env.DEVICE_OPENCODE_WORKING_DIRECTORY || process.cwd());
  const [output, agents, entries, connection] = await Promise.all([
    probeCommand(binary, ['--version'], { cwd, signal }),
    openCodeAgents(binary, signal, true),
    openCodeData(binary, ['api', 'config.get'], signal),
    resolveHarborOpenCodeModel(binary, model, signal, { mounted: true, verifyCatalog }),
  ]);
  signal.throwIfAborted();
  const version = output?.replace(/^opencode\s+/i, '').replace(/^v/, '');
  if (!version || !/^2\.\d+\.\d+(?:-[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*)?$/.test(version) || !entries.length) throw unavailable();
  if (!agents?.some(item => item.id === agent && !item.hidden)) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  const definitions = Object.fromEntries(agents.map(item => [item.id, openCodeAgentDefinition(item)]));
  const directories: string[] = [];
  const documents: { info: OpenCodeSettings; origin: string }[] = [];
  for (const entry of entries) {
    if (openCodeObject(entry) && entry.type === 'directory' && typeof entry.path === 'string') {
      directories.push(resolve(cwd, entry.path));
    } else if (openCodeObject(entry) && entry.type === 'document' && openCodeObject(entry.info)) {
      documents.push({ info: entry.info, origin: typeof entry.path === 'string' ? dirname(resolve(cwd, entry.path)) : cwd });
    } else throw unavailable();
  }
  const config = documents.reduce<OpenCodeSettings>((combined, { info }) => mergeOpenCodeSettings(combined, info), {});
  const fields = ['agents', 'commands', 'permissions', 'instructions', 'skills', 'references', 'mcp', 'websearch', 'policies'];
  const settings = Object.fromEntries(fields.filter(key => Object.hasOwn(config, key)).map(key => [key, config[key]]));
  const plugins = new Map<string, unknown>();
  const mcpOrigins: Record<string, string> = Object.create(null);
  for (const { info, origin } of documents) {
    for (const plugin of Array.isArray(info.plugins) ? info.plugins : []) {
      const spec = typeof plugin === 'string' ? plugin : plugin?.package;
      if (typeof spec !== 'string') throw unavailable();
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
  if (maskedOpenCodeConfiguration(settings) || maskedOpenCodeConfiguration([...plugins.values()]) || !connection) throw unavailable();
  const profile = { settings, plugins: [...plugins.values()], directories, mcpOrigins, cwd };
  const adapter = { agent, version, definition: definitions[agent], definitions };
  const descriptor = { executable: await realpath(binary), agent, version, profile };
  if (Buffer.byteLength(JSON.stringify(adapter)) > 96 * 1024 || Buffer.byteLength(JSON.stringify(descriptor)) > 8 * 1024 * 1024) throw unavailable();
  return { connection, adapter, descriptor };
}
export async function checkHarborOpenCodeSelection(binary: string | undefined, configuredModel: string | undefined,
  agent: string, model: string, signal: AbortSignal) {
  if (!binary || configuredModel && !modelNames([configuredModel]).includes(model)) throw new Error(selectionUnavailable);
  const options = { verifyCatalog: !configuredModel };
  if (agent !== 'opencode') {
    await resolveMountedHarborOpenCode(binary, agent.replace(/^opencode-host\./, ''), model, signal, options);
  } else {
    await resolveHarborOpenCodeModel(binary, model, signal, options);
  }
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

async function enterpriseJiuwenAgents(script?: string) {
  if (!script) return [];
  const config = process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG ??
    join(process.env.AGENT_INSIGHT_HOME || join(homedir(), '.agent-insight'), 'client', 'jiuwen-enterprise.json');
  if (!await access(config).then(() => true, () => false)) return [];
  const output = await probeCommand(process.execPath, ['-e', `
    const { enterpriseWs } = require(process.argv[1]);
    enterpriseWs.refresh().then(catalog => {
      process.stdout.write(JSON.stringify(catalog?.agentCatalog.filter(row => row.ready) ?? []));
    }).catch(() => { process.exitCode = 1; });
  `, join(dirname(script), 'enterprise-control.cjs')], { timeout: 8000 });
  if (!output) return [];
  try {
    const entries = JSON.parse(output) as { id: string; label?: string; models: unknown[]; traceAgentName?: string }[];
    return entries.filter(row => /^jiuwen-ee-[0-9a-f]{32}$/.test(row.id))
      .slice(0, 32).map(row => ({
        id: row.id,
        label: row.label?.replace(/ · JiuwenSwarm Enterprise$/, '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 256) || row.id,
        models: modelNames(row.models),
        ...(row.traceAgentName && row.traceAgentName.length <= 128 && !/[\x00-\x1f\x7f]/.test(row.traceAgentName) &&
          { traceAgentName: row.traceAgentName }),
      }));
  } catch { return []; }
}

export async function detectDevicePlatforms(openCode: string | undefined, configuredModel: string | undefined, script?: string): Promise<DevicePlatformReport> {
  const [openCodeCatalog, agents, xiaoO, personal, enterprise] = await Promise.all([
    openCode ? openCodeModels(openCode, configuredModel) : undefined,
    openCode ? openCodeAgents(openCode) : undefined,
    xiaoOPlatform(script), personalJiuwenModels(), enterpriseJiuwenAgents(script),
  ]);
  const models = modelNames([...personal, ...enterprise.flatMap(agent => agent.models)]);
  const jiuwenAgents = [...(personal.length ? [{ id: 'jiuwenswarm', label: 'jiuwenswarm', models: personal }] : []), ...enterprise];
  const openCodeTargets = [...new Set(agents?.map(row => row.id))].slice(0, 32)
    .map(id => ({ id, label: id, models: [] as string[] }));
  const configuredOpenCodeVersion = !agents && openCode && configuredModel
    ? await probeCommand(openCode, ['--version'])
    : undefined;
  const defaultOpenCodeAvailable = openCodeCatalog?.length &&
    (agents || /^(?:opencode\s+)?v?2\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/i.test(configuredOpenCodeVersion ?? ''));
  const platforms: DevicePlatformReport = [
    ...(openCodeCatalog ? [{ id: 'opencode' as const, models: openCodeCatalog,
      ...(openCodeTargets.length || !defaultOpenCodeAvailable ? { evaluationAgents: openCodeTargets } : {}) }] : []),
    ...(xiaoO ? [xiaoO] : []),
    ...(models.length ? [{ id: 'openjiuwen' as const, models, evaluationAgents: jiuwenAgents,
      benchmarkAgents: jiuwenAgents.map(({ id, models }) => ({ id, models })) }] : []),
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
    if (platform.benchmarkAgents) platform.benchmarkAgents = platform.evaluationAgents?.filter(agent => agent.models.length)
      .map(({ id, models }) => ({ id, models }));
  }
  return platforms;
}

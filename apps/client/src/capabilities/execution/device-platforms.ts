import { isOpenCodeAgentId } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import type { DevicePlatformReport } from '../../../../../packages/core/foundation/device-management/device-lifecycle-service';
import { findExecutable, findPython, probeCommand } from './environment-probe';
import { personalJiuwenEndpoint } from './native-jiuwen-evaluation';

function modelNames(names: unknown[]) {
  return [...new Set(names.flatMap(name => typeof name === 'string' && name.trim() && name.length <= 256 &&
    !/[\x00-\x1f\x7f]/.test(name) ? [name.trim()] : []))].sort();
}

async function openCodeData(binary: string, args: string[], signal?: AbortSignal): Promise<unknown[]> {
  const output = await probeCommand(binary, ['--standalone', ...args], {
    cwd: process.env.DEVICE_OPENCODE_WORKING_DIRECTORY,
    maxBuffer: 2 * 1024 * 1024, signal,
    env: { ...process.env, OPENCODE_CONFIG: process.env.DEVICE_OPENCODE_CONFIG ?? process.env.OPENCODE_CONFIG,
      OPENCODE_DISABLE_MODELS_FETCH: 'true', OPENCODE_DISABLE_AUTOUPDATE: '1' },
  });
  if (!output) return [];
  try {
    const response: unknown = JSON.parse(output);
    if (Array.isArray(response)) return response;
    const data = response && typeof response === 'object' && 'data' in response ? response.data : undefined;
    return Array.isArray(data) ? data : [];
  } catch { return []; }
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
  disabled?: boolean; hidden?: boolean; color?: string; steps?: number };

function openCodeAgent(value: unknown): value is OpenCodeAgent {
  if (!value || typeof value !== 'object') return false;
  const agent = value as Partial<OpenCodeAgent>;
  return typeof agent.id === 'string' && isOpenCodeAgentId(agent.id) &&
    (agent.mode === 'all' || agent.mode === 'primary') && !agent.disabled && !agent.hidden;
}

async function openCodeAgents(binary: string, signal?: AbortSignal) {
  return (await openCodeData(binary, ['api', 'agent.list'], signal)).filter(openCodeAgent);
}

export async function resolveOpenCodeAgent(binary: string | undefined, id: string, signal: AbortSignal) {
  const agent = binary && (await openCodeAgents(binary, signal)).find(row => row.id === id);
  if (!agent) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  const { system, description, mode, color, steps } = agent;
  const definition = JSON.stringify({ system, description, mode, color, steps });
  if (Buffer.byteLength(definition) > 32 * 1024) throw new Error('DEVICE_OPENCODE_AGENT_UNAVAILABLE');
  return definition;
}

export async function resolveHarborOpenCodeModel(binary: string | undefined, model: string, signal: AbortSignal) {
  if (process.env.HARBOR_MODEL_API_KEY_NAME || process.env.INSIGHT_HARBOR_MODEL_CONFIG) return;
  const missing = () => new Error('DEVICE_HARBOR_OPENCODE_MODEL_UNAVAILABLE');
  if (!binary) throw missing();
  const catalog = await openCodeData(binary, ['api', 'model.list'], signal);
  const row = catalog.filter(openCodeModel).find(item => item.providerID + '/' + item.id === model);
  if (!row) throw missing();
  const { apiKey: configuredKey, baseURL, ...settings } = row.settings ?? {};
  let apiKey = configuredKey;
  if (apiKey === undefined) {
    const providers = await openCodeData(binary, ['api', 'provider.list'], signal) as { id?: string; integrationID?: string }[];
    const integration = providers.find(item => item?.id === row.providerID)?.integrationID;
    if (integration && /^[a-zA-Z0-9_.-]{1,128}$/.test(integration)) {
      const auth = await openCodeData(binary, ['auth', 'export', integration], signal) as
        { integrationID?: string; active?: boolean; value?: { type?: string; key?: string } }[];
      const credential = auth.find(item => item?.active === true && item.integrationID === integration)?.value;
      if (credential?.type !== 'key' || typeof credential.key !== 'string') throw missing();
      apiKey = credential.key;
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
async function xiaoOPlatform(script?: string): Promise<DevicePlatformReport[number] | undefined> {
  const binary = await findExecutable('xiaoo');
  if (!binary) return;
  const [version, python] = await Promise.all([probeCommand(binary, ['--cli', '--version']), script && findPython(11)]);
  if (!version || !/^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9.-]+)?$/.test(version)) return;
  const platform = { id: 'xiaoo', version } as const;
  if (!script || !python) return platform;
  const output = await probeCommand(python, [join(dirname(script), 'benchmark.py'), 'xiaoo-model']);
  if (!output) return platform;
  try {
    const models = modelNames([JSON.parse(output).model]);
    return { ...platform, models };
  } catch { return platform; }
}

function personalJiuwenModels() {
  const url = personalJiuwenEndpoint();
  if (!url) return Promise.resolve([]);
  return new Promise<string[]>(resolve => {
    const socket = new WebSocket(url, { handshakeTimeout: 3500, maxPayload: 128 * 1024 });
    const finish = (models: string[]) => {
      clearTimeout(timeout);
      resolve(models);
      socket.terminate();
    };
    const timeout = setTimeout(() => finish([]), 3500);
    socket.on('error', () => finish([]));
    socket.once('close', () => finish([]));
    socket.once('open', () => socket.send(JSON.stringify({ type: 'req', id: 'catalog', method: 'models.list', params: {} })));
    socket.on('message', raw => {
      try {
        const data = JSON.parse(raw.toString());
        if (data?.id !== 'catalog') return;
        const names = data.ok && Array.isArray(data.payload?.models) ? data.payload.models.map((row: { model_name?: unknown }) => row?.model_name) : [];
        finish(modelNames(names.filter((name: unknown, index: number) => names.indexOf(name) === index && names.lastIndexOf(name) === index)));
      } catch { /* Ignore unrelated or malformed gateway events. */ }
    });
  });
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
    openCode ? openCodeAgents(openCode) : [],
    xiaoOPlatform(script), personalJiuwenModels(), enterpriseJiuwenAgents(script),
  ]);
  const models = modelNames([...personal, ...enterprise.flatMap(agent => agent.models)]);
  const jiuwenAgents = [...(personal.length ? [{ id: 'jiuwenswarm', label: 'jiuwenswarm', models: personal }] : []), ...enterprise];
  const platforms: DevicePlatformReport = [
    ...(openCodeCatalog ? [{ id: 'opencode' as const, models: openCodeCatalog, evaluationAgents: [...new Set(agents.map(row => row.id))]
      .slice(0, 32).map(id => ({ id, label: id, models: [] as string[] })) }] : []),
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

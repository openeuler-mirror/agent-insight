import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { createServer as createSocket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { maximumToolSessionMs, runNativeToolSession, type NativeToolBridge } from './native-tools';
import type { Logger } from '../../../common/logging/logger';
import { spawn } from 'node:child_process';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { mkdir, open, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { RuntimeModel } from '../../../model-config/model-configuration-service';
import type { CallContext } from '../../../common/context/call-context';
import type { AgentRuntimeInput } from '../../interfaces/agent-runtime';
import type { RuntimeEnvironment, RuntimeProvider, RuntimeWorkspace } from '../../interfaces/internal/runtime-provider';
import type { ErrorCategory } from '../../../common/errors/error-code';
import { ApplicationError } from '../../../common/errors/runtime';

interface OpenCodeSettings {
  readonly binary: string;
  /** Observer for validated CLI run events. Never receives process configuration or stderr. */
  readonly onRunEvent?: (event: Record<string, unknown>) => void;
  readonly declaredToolsOnly?: boolean;
  readonly maximumTimeoutMs?: number;
  readonly logger?: Logger;
  readonly instanceId?: string;
}

type OpenCodeOptions = OpenCodeSettings & ({ readonly configPath: string; readonly config?: never } |
  { readonly config: object; readonly configPath?: never }) & {
  readonly model: string;
  readonly systemPrompt?: string;
  /** Trusted, per-execution native tool bridge. Never loaded from project files. */
  readonly toolBridge?: NativeToolBridge;
}

export function bundledOpenCodeBinary(): string {
  return createRequire(import.meta.url).resolve('@opencode/cli/bin/opencode.exe');
}

const maximumConfigBytes = 128 * 1024;
const maximumPromptBytes = 24 * 1024;
const maximumProcessBytes = 1024 * 1024;

const denyAll = [{ action: '*', resource: '*', effect: 'deny' }];
const denyExternalExtensions = ['mcp.use', 'skill.use', 'plugin.use'].map(action => ({ action, resource: '*', effect: 'deny' }));

function runtimeError(code: string, category: ErrorCategory, message: string, retryable = false) {
  return new ApplicationError({ code, category, safeMessage: message, retryable });
}

const configurationError = () => runtimeError('AGENT_RUNTIME_CONFIG_INVALID', 'unavailable', 'OpenCode 运行时配置无效。');
const processFailure = () => runtimeError('AGENT_RUNTIME_FAILED', 'upstream-failure', 'OpenCode 执行失败或没有返回完整答复。');
const isolatedFailure = () => runtimeError('AGENT_RUNTIME_ISOLATION_UNAVAILABLE', 'unavailable', 'OpenCode 无法在隔离配置下运行。');
const cancelled = () => runtimeError('AGENT_RUNTIME_CANCELLED', 'conflict', 'OpenCode 执行已停止。');
const timedOut = () => runtimeError('AGENT_RUNTIME_TIMEOUT', 'unavailable', 'OpenCode 执行超时。', true);

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseConfig(path: string): unknown {
  const descriptor = openSync(path, 'r');
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maximumConfigBytes) throw configurationError();
    const buffer = Buffer.alloc(maximumConfigBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const size = readSync(descriptor, buffer, length, buffer.length - length, null);
      if (!size) break;
      length += size;
    }
    if (length > maximumConfigBytes) throw configurationError();
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length))) as unknown;
  } finally {
    closeSync(descriptor);
  }
}

function isolatedConfig(options: OpenCodeOptions, snapshot?: unknown) {
  try {
    const match = /^([A-Za-z0-9_-]+)\/([A-Za-z0-9_.:/-]+)$/.exec(options.model);
    if (!isAbsolute(options.binary) || (options.configPath !== undefined && !isAbsolute(options.configPath)) || !match) throw configurationError();
    const [, providerId, modelId] = match;
    const data = snapshot ?? (options.configPath === undefined ? options.config : parseConfig(options.configPath));
    const provider = record(record(record(data)?.providers)?.[providerId]);
    const packageName = provider?.package;
    const configuredSettings = record(provider?.settings);
    const model = record(record(provider?.models)?.[modelId]);
    if (typeof packageName !== 'string' || !['@opencode/ai/providers/openai-compatible','@opencode/ai/providers/anthropic'].includes(packageName) || !model ||
        typeof configuredSettings?.baseURL !== 'string') throw configurationError();
    const baseUrl = new URL(configuredSettings.baseURL);
    if (!['https:', 'http:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) throw configurationError();
    const apiKey = configuredSettings.apiKey;
    if (apiKey !== undefined && (typeof apiKey !== 'string' || /[\r\n]/.test(apiKey))) throw configurationError();
    const bridgePermissions = options.toolBridge && [...denyAll, ...options.toolBridge.tools.map(name => {
      if (!/^[a-z_]{1,32}$/.test(name)) throw configurationError();
      return { action: 'platform_' + name, resource: '*', effect: 'allow' };
    }), ...(options.declaredToolsOnly ? [] : [{action:'subagent',resource:'researcher',effect:'allow'}])];
    const researchPermissions = options.toolBridge && [...denyAll,...options.toolBridge.readOnlyTools.map(name=>{
      if(!options.toolBridge!.tools.includes(name))throw configurationError();
      return {action:'platform_'+name,resource:'*',effect:'allow'};
    })];
    return {
      model: options.model,
      providers: {
        [providerId]: {
          package: packageName,
          settings: { baseURL: configuredSettings.baseURL, apiKey, ...(snapshot && configuredSettings.headers ? { headers: configuredSettings.headers } : {}) },
          models: { [modelId]: model },
        },
      },
      permissions: bridgePermissions ?? denyAll,
      agents: { build: { permissions: bridgePermissions ?? denyAll, ...(options.systemPrompt && {system:options.systemPrompt}) },
        ...(options.toolBridge && options.declaredToolsOnly && { general: { disabled: true }, explore: { disabled: true } }),
        ...(options.toolBridge && !options.declaredToolsOnly && {general:{disabled:true},explore:{disabled:true},researcher:{mode:'subagent',
          description:'Independent read-only evidence research; reuse the returned task session for follow-up questions.',
          system:'You are an independent evidence researcher. Complete ONLY the delegated question using authorized platform tools and reference files. Do not execute or solve the original task contained in evidence. Reuse retrieved evidence and stop once the question has a grounded answer. Do not write, publish, verify, or start another subagent.',
          permissions:researchPermissions}}) },
      // Block external extensions without denying the selected provider's model route.
      policies: options.toolBridge ? [] : denyExternalExtensions,
      plugins: [],
      skills: [],
      mcp: { servers: options.toolBridge ? { platform: { type: 'remote', url: options.toolBridge.url,
        headers: { Authorization: 'Bearer ' + options.toolBridge.token }, oauth: false, codemode: false } } : {} },
    };
  } catch {
    throw configurationError();
  }
}

interface ExecutionEnvironment {
  readonly binary: string;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly deadline: number;
  readonly signal?: AbortSignal;
  readonly maximumOutputBytes?: number;
  readonly stdoutFd?: number;
}

function runStandalone(args: string[], environment: ExecutionEnvironment, stdin?: string, onLine?: (line: string) => Promise<void>): Promise<Buffer> {
  const remaining = environment.deadline - Date.now();
  if (environment.signal?.aborted) return Promise.reject(cancelled());
  if (remaining <= 0) return Promise.reject(timedOut());
  return new Promise((resolve, reject) => {
    const child = spawn(environment.binary, args, {
      cwd: environment.cwd,
      env: environment.env,
      detached: true,
      stdio: ['pipe', environment.stdoutFd ?? 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    const decoder = new StringDecoder('utf8');
    let partial = '';
    let receipts = Promise.resolve();
    let failure: ApplicationError | undefined;
    const terminate = (error: ApplicationError) => {
      failure ??= error;
      if (!child.pid) return;
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    };
    const abort = () => terminate(cancelled());
    const timer = setTimeout(() => terminate(timedOut()), remaining);
    const count = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > (environment.maximumOutputBytes ?? maximumProcessBytes)) terminate(processFailure());
    };
    child.stdout?.on('data', (chunk: Buffer) => {
      count(chunk);
      if (failure) return;
      chunks.push(chunk);
      if (onLine) {
        const lines = (partial + decoder.write(chunk)).split('\n');
        partial = lines.pop() ?? '';
        for (const line of lines) {
          receipts = receipts.then(() => onLine(line)).catch(() => terminate(processFailure()));
        }
      }
    });
    child.stderr?.on('data', count);
    child.stdin?.on('error', () => terminate(processFailure()));
    child.on('error', () => terminate(processFailure()));
    child.on('close', async code => {
      await receipts;
      if (onLine && partial.trim() && !failure) {
        try { await onLine(partial + decoder.end()); } catch { terminate(processFailure()); }
      }
      clearTimeout(timer);
      environment.signal?.removeEventListener('abort', abort);
      if (failure || code !== 0) reject(failure ?? new ApplicationError(processFailure().definition, {
        cause: new Error('OpenCode ' + (args[0] === 'api' ? args.find(value => /^[a-z]+(?:\.[a-zA-Z]+)+$/.test(value)) ?? 'api' : args[0]) + ' exited with code ' + code),
      }));
      else resolve(Buffer.concat(chunks));
    });
    environment.signal?.addEventListener('abort', abort, { once: true });
    if (environment.signal?.aborted) abort();
    else child.stdin?.end(stdin);
  });
}

/** Keep discovery and execution in the same private Location. Starting a new
 * standalone process for each command discards the discovered MCP catalog. */
async function withNativeServer<T>(environment: ExecutionEnvironment, work: (server: string) => Promise<T>): Promise<T> {
  const socket = createSocket();
  await new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const server = 'http://127.0.0.1:' + port;
  const password = randomBytes(32).toString('hex');
  environment.env.OPENCODE_PASSWORD = password;
  environment.env.OPENCODE_USERNAME = 'opencode';
  const authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
  const child = spawn(environment.binary, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
    cwd: environment.cwd, env: environment.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let failed = false;
  let bytes = 0;
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const terminate = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } };
  const consume = (data: Buffer) => { bytes += data.length; if (bytes > maximumProcessBytes) { failed = true; terminate(); } };
  child.stdout.on('data', consume); child.stderr.on('data', consume);
  child.once('error', () => { failed = true; });
  const remaining = environment.deadline - Date.now();
  const timeout = setTimeout(terminate, Math.max(1, remaining));
  environment.signal?.addEventListener('abort', terminate, { once: true });
  try {
    while (true) {
      if (environment.signal?.aborted) throw cancelled();
      if (Date.now() >= environment.deadline) throw timedOut();
      if (failed || child.exitCode !== null || child.signalCode !== null) throw processFailure();
      const response = await fetch(server + '/openapi.json', { headers: { Authorization: authorization }, signal: AbortSignal.timeout(Math.min(500, environment.deadline - Date.now())) }).catch(() => undefined);
      if (response?.ok) { await response.body?.cancel(); break; }
      await response?.body?.cancel();
      await delay(20, undefined, { signal: environment.signal });
    }
    return await work(server);
  } catch (error) {
    if (environment.signal?.aborted) throw cancelled();
    if (Date.now() >= environment.deadline) throw timedOut();
    throw error;
  } finally {
    clearTimeout(timeout); environment.signal?.removeEventListener('abort', terminate);
    terminate(); await closed;
  }
}

async function readConfigOutput(environment: ExecutionEnvironment, connection: string[], configDirectory: string) {
  // OpenCode can exit before flushing a large config to a pipe. Keep only a private, unnamed file descriptor.
  const path = join(dirname(configDirectory), 'config-output');
  const file = await open(path, 'wx+', 0o600);
  try {
    await unlink(path);
    await runStandalone(['api', ...connection, 'config.get'], { ...environment, stdoutFd: file.fd });
    const { size } = await file.stat();
    if (size > (environment.maximumOutputBytes ?? maximumProcessBytes)) throw processFailure();
    const output = Buffer.alloc(size);
    const { bytesRead } = await file.read(output, 0, size, 0);
    if (bytesRead !== size) throw isolatedFailure();
    return output.toString('utf8').trim();
  } finally {
    await file.close();
  }
}

async function verifyConfig(environment: ExecutionEnvironment, connection: string[], configPath: string, configDirectory: string) {
  for (let attempt = 0; ; attempt++) {
    const output = await readConfigOutput(environment, connection, configDirectory);
    let entries: unknown;
    try {
      entries = JSON.parse(output);
    } catch {
      if (attempt < 2 && output.startsWith('[') && !output.endsWith(']')) continue;
      throw isolatedFailure();
    }
    if (!Array.isArray(entries) || !entries.length ||
        !entries.some(entry => entry?.type === 'document' && entry?.path === configPath) ||
        !entries.every(entry => (entry?.type === 'document' && entry?.path === configPath) ||
          (entry?.type === 'directory' && entry?.path === configDirectory))) throw isolatedFailure();
    return;
  }
}

function assistantResult(output: Buffer, tools = false) {
  try {
    const textByMessage = new Map<string, string[]>();
    let currentMessage: string | undefined;
    let sawFinish = false;
    let completedMessage: string | undefined;
    let completedTextMessage: string | undefined;
    let sessionId: string | undefined;
    for (const line of new TextDecoder('utf-8', { fatal: true }).decode(output).split('\n')) {
      if (!line.trim()) continue;
      const event = record(JSON.parse(line));
      if (!event || typeof event.sessionID !== 'string' || !event.sessionID ||
          (sessionId && event.sessionID !== sessionId) ||
          event.type === 'error' || (!tools && (event.type === 'tool_use' || event.type === 'tool'))) throw processFailure();
      sessionId = event.sessionID;
      const part = record(event.part);
      if (typeof part?.messageID !== 'string' || !part.messageID) throw processFailure();
      // OpenCode may omit step_start on the final assistant reply following a tool call.
      if (part.messageID !== currentMessage || event.type === 'step_start') {
        currentMessage = part.messageID;
        sawFinish = false;
        completedMessage = undefined;
        completedTextMessage = undefined;
      }
      if (event.type === 'text' && part.type === 'text' && typeof part.text === 'string') {
        const previous = textByMessage.get(part.messageID) ?? [];
        previous.push(part.text);
        textByMessage.set(part.messageID, previous);
        const time = record(part.time);
        completedTextMessage = typeof time?.end === 'number' && Number.isFinite(time.end) ? part.messageID : undefined;
      }
      if (event.type === 'step_finish') {
        sawFinish = true;
        completedMessage = part.reason === 'stop' ? part.messageID : undefined;
      }
    }
    // OpenCode v2 can emit only the finalized text event on a completed run.
    if (!sawFinish) completedMessage = completedTextMessage;
    const text = completedMessage ? textByMessage.get(completedMessage)?.join('') : undefined;
    if (!text?.trim() || !sessionId) throw processFailure();
    return { text, sessionId };
  } catch {
    throw processFailure();
  }
}

function fromRegistry(settings: OpenCodeSettings, current: RuntimeModel): OpenCodeOptions {
  const { model, baseURL, apiKey, headers, protocol } = current;
  return { ...settings, model: 'platform/' + model, config: { providers: { platform: {
    package: '@opencode/ai/providers/' + protocol,
    settings: { baseURL, apiKey, headers },
    models: { [model]: { name: model, ...(current.limit && { limit: current.limit }) } },
  } } } };
}

interface OpenCodeInstance {
  readonly context: CallContext;
  readonly environment: RuntimeEnvironment;
  readonly controller: AbortController;
  readonly options: OpenCodeOptions;
  readonly config: ReturnType<typeof isolatedConfig>;
}

async function executeCli(instance: OpenCodeInstance, context: CallContext, input: AgentRuntimeInput,
  workspace?: RuntimeWorkspace, bridge?: NativeToolBridge) {
  const { config, options, environment: { root, cwd, deadline } } = instance;
  const model = input.model ?? options.model;
  const baseConfig = model === options.model && !input.system && !bridge ? config
    : isolatedConfig({ ...options, model, toolBridge: bridge, systemPrompt: input.system }, config);
  const paths = workspace?.paths ?? [];
  const permissions = workspace ? [
    ...denyAll,
    ...paths.map(resource => ({ action: 'read', resource, effect: 'allow' })),
    ...workspace.writable.map(resource => ({ action: 'edit', resource, effect: 'allow' })),
  ] : denyAll;
  const executionConfig = workspace ? { ...baseConfig, permissions, agents: { build: { permissions } } } : baseConfig;
  const configDirectory = join(root, 'config');
  const extraCA = process.env.NODE_EXTRA_CA_CERTS;
  const temporary = join(root, 'tmp');
  const configPath = join(configDirectory, 'opencode.json');
  await writeFile(configPath, JSON.stringify(executionConfig), { mode: 0o600 });
  const environment: ExecutionEnvironment = {
    binary: options.binary, cwd, deadline, signal: context.signal,
    ...(bridge && {maximumOutputBytes:8 * 1024 * 1024}),
    env: {
      PATH: '/usr/bin:/bin',
      HOME: root,
      USERPROFILE: root,
      PWD: cwd,
      TMPDIR: temporary,
      ...(extraCA?.trim() && { NODE_EXTRA_CA_CERTS: resolve(extraCA) }),
      XDG_CONFIG_HOME: configDirectory,
      XDG_DATA_HOME: join(root, 'data'),
      XDG_STATE_HOME: join(root, 'state'),
      XDG_CACHE_HOME: join(root, 'cache'),
      OPENCODE_TEST_HOME: root,
      OPENCODE_CONFIG: configPath,
      OPENCODE_CONFIG_DIR: configDirectory,
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
      OPENCODE_CONFIG_PROJECT_DISABLE: 'true',
      OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
      OPENCODE_DISABLE_CLAUDE_CODE: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_DISABLE_AUTOUPDATE: 'true',
    },
  };
  if (!bridge) await verifyConfig(environment, ['--standalone'], configPath, configDirectory);
  let receiptCount = 0;
  const onTool = (workspace || bridge || options.onRunEvent) && (async (line: string) => {
    if (!line.trim() || receiptCount >= 80) return;
    const event = record(JSON.parse(line));
    if (event) options.onRunEvent?.(event);
    if (bridge && event?.type === 'step_finish') {
      const part = record(event.part), tokens = record(part?.tokens);
      const inputTokens = typeof tokens?.input === 'number' ? tokens.input : 0;
      const outputTokens = typeof tokens?.output === 'number' ? tokens.output : 0;
      const reasoningTokens = typeof tokens?.reasoning === 'number' ? tokens.reasoning : 0;
      const reason = typeof part?.reason === 'string' ? part.reason : 'unknown';
      options.logger?.log(reason === 'length' ? 'warn' : 'info','Agent model step completed',
        {requestId:context.requestId,module:'agent-runtime',instanceId:options.instanceId??'opencode',...(reason==='length'&&{code:'MODEL_COMPLETION_TRUNCATED'})},
        {operation:'agent.model.complete',inputTokens,outputTokens,reasoningTokens,status:reason});
      await input.onEvent?.({kind:'tool',name:`model · input ${inputTokens} · output ${outputTokens} · reasoning ${reasoningTokens} · finish ${reason}`,status:'completed'});
      return;
    }
    if (!workspace || event?.type !== 'tool_use' && event?.type !== 'tool') return;
    const part = record(event.part);
    const state = record(part?.state);
    if ((state?.status !== 'completed' && state?.status !== 'error') ||
        typeof part?.tool !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(part.tool)) return;
    const toolInput = record(state.input);
    const target = toolInput?.filePath ?? toolInput?.path;
    const path = typeof target === 'string' ? relative(cwd, resolve(cwd, target)) : undefined;
    receiptCount++;
    await workspace.onTool({ kind: 'tool', tool: part.tool, path: path && paths.includes(path) ? path : undefined, status: state.status });
  });
  const run = (connection: string[]) => runStandalone([
    'run', ...connection, '--format', 'json', '--model', model, '--agent', 'build',
    '--title', workspace ? 'Skill optimization' : bridge ? 'Platform agent task' : 'Evaluation case',
  ], environment, input.prompt, onTool);
  const output = bridge ? await withNativeServer(environment, async server => {
    const connection = ['--server', server];
    await verifyConfig(environment, connection, configPath, configDirectory);
    while (true) {
      const catalog = JSON.parse((await runStandalone(['api', ...connection, 'mcp.list'], environment)).toString('utf8'));
      const entry = catalog.data?.find((item: { name: string }) => item.name === 'platform');
      if (entry?.status?.status === 'connected') break;
      if (entry?.status?.status === 'failed' || entry?.status?.status === 'disabled' || entry?.status?.status === 'needs_auth')
        throw runtimeError('AGENT_RUNTIME_TOOLS_UNAVAILABLE', 'unavailable', '平台工具尚未就绪。', true);
      await delay(20, undefined, { signal: environment.signal });
    }
    await runStandalone(['api', ...connection, 'experimental.mcp.connect', '--param', 'server=platform'], environment);
    // The native registry coalesces MCP discovery notifications for 100 ms.
    // A connection acknowledgement alone does not mean its tools were materialized.
    await delay(Math.min(150, Math.max(0, environment.deadline - Date.now())), undefined, { signal: environment.signal });
    await runStandalone(['api', ...connection, 'agent.get', '--param', 'agentID=build'], environment);
    options.logger?.log('info', 'Agent tools initialized', { requestId: context.requestId, module: 'agent-runtime', instanceId: options.instanceId ?? 'opencode' },
      { operation: 'agent.tools.ready', toolCount: bridge.tools.length });
    return run(connection);
  }) : await run(['--standalone']);
  return assistantResult(output, !!workspace || !!bridge);
}

export function createOpenCodeProvider(settings: OpenCodeSettings | OpenCodeOptions): RuntimeProvider<OpenCodeInstance> {
  const fixed = 'model' in settings ? { options: settings, config: isolatedConfig(settings) } : undefined;
  const modelBinding = fixed && 'opencode-config:' + createHash('sha256')
    .update(JSON.stringify({ model: fixed.options.model, providers: fixed.config.providers })).digest('hex');
  return {
    key: 'opencode', version: '1.0.0', modelBinding,
    capabilities: {
      workspace: true, toolProtocol: 'native', maximumTimeoutMs: settings.maximumTimeoutMs ?? 300_000,
      maximumToolTimeoutMs: maximumToolSessionMs,
    },
    async initialize(context, environment) {
      const options = fixed?.options ?? (environment.model && fromRegistry(settings, environment.model));
      if (!options || (fixed && environment.model)) throw configurationError();
      const config = fixed?.config ?? isolatedConfig(options, options.config);
      const controller = new AbortController();
      await Promise.all(['config', 'tmp'].map(dir => mkdir(join(environment.root, dir), { mode: 0o700 })));
      return { context: { ...context, signal: controller.signal }, environment, controller, config, options };
    },
    async execute(instance, input, workspace) {
      const { context, options } = instance;
      if (input.inputs?.length || Buffer.byteLength(input.prompt) > (input.systemAgent ? 512 * 1024 : maximumPromptBytes)) {
        throw runtimeError('AGENT_RUNTIME_INPUT_INVALID', 'invalid-input', 'OpenCode 执行输入无效。');
      }
      if (input.model?.startsWith('opencode-config:')) {
        if (input.model !== modelBinding) throw runtimeError('AGENT_RUNTIME_MODEL_CHANGED', 'conflict',
          'The configured OpenCode model changed. Submit a new task.');
        input = { ...input, model: options.model };
      }
      if (input.tools?.length) return runNativeToolSession(context, input, {
        execute: (scope, request, bridge) => executeCli(instance, scope, request, undefined, bridge),
        logger: options.logger, instanceId: options.instanceId, declaredToolsOnly: options.declaredToolsOnly,
      });
      const { text, sessionId } = await executeCli(instance, context, input, workspace);
      return { text, sessionId, artifacts: [] };
    },
    cancel(instance) {
      instance.controller.abort();
    },
    async dispose(instance) {
      instance.controller.abort();
      await rm(join(instance.environment.root, 'config'), { recursive: true, force: true });
    },
  };
}

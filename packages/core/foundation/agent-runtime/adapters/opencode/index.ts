import { createHash, randomBytes } from 'node:crypto';
import { createServer as createSocket } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { maximumToolSessionMs, runNativeToolSession, type NativeToolBridge } from './native-tools';
import type { Logger } from '../../../common/logging/logger';
import { spawn } from 'node:child_process';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { CallContext } from '../../../common/context/call-context';
import type { AgentRuntimeInput, AgentRuntimeProvider } from '../..';
import type { ErrorCategory } from '../../../common/errors/error-code';
import { ApplicationError } from '../../../common/errors/runtime';

type OpenCodeOptions = ({ readonly configPath: string; readonly config?: never } |
  { readonly config: object; readonly configPath?: never }) & {
  readonly binary: string;
  readonly maximumTimeoutMs?: number;
  readonly model: string;
  readonly systemPrompt?: string;
  readonly logger?: Logger;
  readonly instanceId?: string;
  /** Trusted, per-execution native tool bridge. Never loaded from project files. */
  readonly toolBridge?: NativeToolBridge;
}

const maximumConfigBytes = 128 * 1024;
const maximumPromptBytes = 24 * 1024;
const maximumProcessBytes = 1024 * 1024;
const defaultTimeoutMs = 120_000;

const denyAll = [{ action: '*', resource: '*', effect: 'deny' }];
const denyExternalExtensions = ['mcp.use', 'skill.use', 'plugin.use'].map(action => ({ action, resource: '*', effect: 'deny' }));
const maximumWorkspaceBytes = 512 * 1024;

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
    }), {action:'subagent',resource:'researcher',effect:'allow'}];
    const researchPermissions = options.toolBridge && [...denyAll,...options.toolBridge.readOnlyTools.map(name=>{
      if(!options.toolBridge!.tools.includes(name))throw configurationError();
      return {action:'platform_'+name,resource:'*',effect:'allow'};
    })];
    return {
      model: options.model,
      providers: {
        [providerId]: {
          package: packageName,
          settings: { baseURL: configuredSettings.baseURL, apiKey },
          models: { [modelId]: model },
        },
      },
      permissions: bridgePermissions ?? denyAll,
      agents: { build: { permissions: bridgePermissions ?? denyAll, ...(options.systemPrompt && {system:options.systemPrompt}) },
        ...(options.toolBridge&&{general:{disabled:true},explore:{disabled:true},researcher:{mode:'subagent',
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
      stdio: ['pipe', 'pipe', 'pipe'],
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
    child.stdout.on('data', (chunk: Buffer) => {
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
    child.stderr.on('data', count);
    child.stdin.on('error', () => terminate(processFailure()));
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
    else child.stdin.end(stdin);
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

function verifyConfig(output: Buffer, configPath: string, configDirectory: string) {
  try {
    const entries: unknown = JSON.parse(output.toString('utf8'));
    if (!Array.isArray(entries) || !entries.length ||
        !entries.some(entry => entry?.type === 'document' && entry?.path === configPath) ||
        !entries.every(entry => (entry?.type === 'document' && entry?.path === configPath) ||
          (entry?.type === 'directory' && entry?.path === configDirectory))) throw isolatedFailure();
  } catch {
    throw isolatedFailure();
  }
}

function assistantResult(output: Buffer, tools = false) {
  try {
    const textByMessage = new Map<string, string[]>();
    let sawStep = false;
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
      if (event.type === 'text' && part.type === 'text' && typeof part.text === 'string') {
        const previous = textByMessage.get(part.messageID) ?? [];
        previous.push(part.text);
        textByMessage.set(part.messageID, previous);
        const time = record(part.time);
        if (typeof time?.end === 'number' && Number.isFinite(time.end)) completedTextMessage = part.messageID;
      }
      if (event.type === 'step_start') {
        sawStep = true;
        completedMessage = undefined;
        completedTextMessage = undefined;
      }
      if (event.type === 'step_finish') {
        sawStep = true;
        completedMessage = part.reason === 'stop' ? part.messageID : undefined;
      }
    }
    // OpenCode v2 can emit only the finalized text event on a completed run.
    if (!sawStep || tools && !completedMessage) completedMessage = completedTextMessage;
    const text = completedMessage ? textByMessage.get(completedMessage)?.join('') : undefined;
    if (!text?.trim() || !sessionId) throw processFailure();
    return { text, sessionId };
  } catch {
    throw processFailure();
  }
}

export interface OpenCodeWorkspaceInput {
  timeoutMs?: number;
  prompt: string;
  files: Readonly<Record<string, string>>;
  writable: readonly string[];
  onTool(event: { kind: 'tool'; tool: string; path?: string; status: 'completed' | 'error' }): Promise<void>;
}

function workspacePaths(input: OpenCodeWorkspaceInput) {
  const paths = [...new Set([...Object.keys(input.files), ...input.writable])];
  if (!paths.length || paths.some(path => !/^[A-Za-z0-9_. /-]+$/.test(path) ||
    path.split('/').some(part => part === '.' || part === '..' || !part || part.startsWith('.'))) ||
    paths.some(path => paths.some(other => other.startsWith(path + '/'))) ||
    Object.values(input.files).reduce((size, file) => size + Buffer.byteLength(file), 0) > maximumWorkspaceBytes) {
    throw runtimeError('AGENT_RUNTIME_INPUT_INVALID', 'invalid-input', 'The Skill files cannot be staged in the OpenCode workspace.');
  }
  return paths;
}

export function createOpenCodeRuntime(options: OpenCodeOptions): AgentRuntimeProvider & {
  runWorkspace(context: CallContext, input: OpenCodeWorkspaceInput): Promise<{ text: string; files: Record<string, string> }>;
} {
  const config = isolatedConfig(options);
  const modelBinding = 'opencode-config:' + createHash('sha256').update(JSON.stringify({model:options.model,providers:config.providers})).digest('hex');
  const maximumTimeoutMs = options.maximumTimeoutMs ?? 300_000;
  async function execute(context: CallContext, input: AgentRuntimeInput, workspace?: OpenCodeWorkspaceInput, bridge = options.toolBridge) {
    const timeout = input.timeoutMs ?? defaultTimeoutMs;
    if (input.agentKey !== 'opencode' || input.inputs?.length || typeof input.prompt !== 'string' ||
        !input.prompt.trim() || input.prompt.includes('\0') || Buffer.byteLength(input.prompt) > (input.systemAgent ? 512 * 1024 : maximumPromptBytes) ||
        !Number.isSafeInteger(timeout) || timeout < 1 || timeout > (bridge ? maximumToolSessionMs : maximumTimeoutMs)) {
      throw runtimeError('AGENT_RUNTIME_INPUT_INVALID', 'invalid-input', 'OpenCode 执行输入无效。');
    }
    if (context.signal?.aborted) throw cancelled();
    const model = input.model ?? options.model;
    const baseConfig = model === options.model && !input.system && !bridge ? config
      : isolatedConfig({ ...options, model, toolBridge:bridge, systemPrompt:input.system }, bridge ? config : undefined);
    const paths = workspace ? workspacePaths(workspace) : [];
    const permissions = workspace ? [
      ...denyAll,
      ...paths.map(resource => ({ action: 'read', resource, effect: 'allow' })),
      ...workspace.writable.map(resource => ({ action: 'edit', resource, effect: 'allow' })),
    ] : denyAll;
    const executionConfig = workspace ? { ...baseConfig, permissions, agents: { build: { permissions } } } : baseConfig;
    const deadline = Date.now() + timeout;
    const temp = await mkdtemp(join(tmpdir(), 'insight-opencode-'));
    try {
      const root = await realpath(temp);
      const cwd = join(root, 'work');
      const configDirectory = join(root, 'config');
      const temporary = join(root, 'tmp');
      const configPath = join(configDirectory, 'opencode.json');
      await Promise.all([cwd, configDirectory, temporary].map(directory => mkdir(directory, { mode: 0o700 })));
      if (workspace) {
        for (const [path, content] of Object.entries(workspace.files)) {
          const target = join(cwd, path);
          await mkdir(dirname(target), { recursive: true, mode: 0o700 });
          await writeFile(target, content, { mode: 0o600 });
        }
      }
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
      if (!bridge) verifyConfig(await runStandalone(['api', '--standalone', 'config.get'], environment), configPath, configDirectory);
      let receiptCount = 0;
      const onTool = (workspace || bridge) && (async (line: string) => {
        if (!line.trim() || receiptCount >= 80) return;
        const event = record(JSON.parse(line));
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
        verifyConfig(await runStandalone(['api', ...connection, 'config.get'], environment), configPath, configDirectory);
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
      const result = assistantResult(output, !!workspace || !!bridge);
      const files: Record<string, string> = Object.create(null);
      if (workspace) {
        let bytes = 0;
        for (const path of paths) {
          const target = join(cwd, path);
          const info = await lstat(target).catch(error => {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            return undefined;
          });
          if (!info) continue;
          bytes += info.size;
          if (!info.isFile() || bytes > maximumWorkspaceBytes || await realpath(target) !== target) throw processFailure();
          files[path] = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(target));
        }
      }
      return { ...result, files };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  return {
    key: 'opencode',
    version: '1.0.0',
    toolProtocol:'native',
    modelBinding,
    maximumTimeoutMs,
    async run(context, input) {
      if (input.model?.startsWith('opencode-config:')) {
        if(input.model !== modelBinding)throw runtimeError('AGENT_RUNTIME_MODEL_CHANGED','conflict','The configured OpenCode model changed. Submit a new task.');
        input = {...input,model:options.model};
      }
      if(input.tools?.length)return runNativeToolSession(context,input,{
        execute:(scope,request,bridge)=>execute(scope,request,undefined,bridge),logger:options.logger,instanceId:options.instanceId,
      });
      const { text, sessionId } = await execute(context, input);
      return { text, sessionId, artifacts: [] };
    },
    runWorkspace(context, workspace) {
      return execute(context, { agentKey: 'opencode', prompt: workspace.prompt, timeoutMs: workspace.timeoutMs }, workspace);
    },
  };
}

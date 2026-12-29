import { encodeTeamHistory } from '../../../../../extensions/observation/agent-runtimes/jiuwen/team-history';
import { harborHarness } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { runNativeTrial, skillNotVerified, type NativeTrialProvider } from './harbor-native-trial';
import { probeCommand } from './environment-probe';
import { enterpriseTraceToken } from './harbor-enterprise';
import { modelConnectionError } from './model-connection-error';
import { isTeamQuota, type TeamQuota, isTeamAsset, matchesTeamAsset, isTeamCommand, type TeamAsset, isEnterpriseEvaluationAgent, jiuwenNoExecutionNodeCode } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { WebSocket } from 'ws';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { DeviceEvaluationInput, NativeEvaluationTrace } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';

export function personalJiuwenEndpoint() {
  try {
    const url = new URL(process.env.AGENT_INSIGHT_JIUWEN_WS_URL || 'ws://127.0.0.1:19000/ws');
    if (url.username || url.password || url.pathname !== '/ws' || url.search || url.hash ||
        !(url.protocol === 'wss:' || url.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return;
    return url;
  } catch { return; }
}

type Destination = { url: string | URL; headers?: Record<string, string> };
type Frame = { id?: string; type?: string; ok?: boolean; event?: string; payload?: Record<string, unknown>; code?: unknown; error?: unknown };
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const failed = (error?: unknown) => modelConnectionError(error) ?? new ApplicationError({ code: 'DEVICE_JIUWEN_FAILED', category: 'upstream-failure',
  safeMessage: 'JiuwenSwarm 未能完成作答。请检查客户端的模型和网关状态。', retryable: false });

function sessionCreateFailure(frame: Frame, enterprise: boolean) {
  const fields = [frame.code, frame.error, frame.payload?.code, frame.payload?.error];
  // Some gateways return SERVICE_UNAVAILABLE and forward only the Runtime's reason.
  const noNode = /\b(?:NO_POD_AVAILABLE|MAX_PODS_REACHED)\b|外部供给池已耗尽|Pod 冷启动中|\bscope \S+ reached max_pods=\d+\b/;
  if (enterprise && fields.some(field => typeof field === 'string' && noNode.test(field))) {
    return new ApplicationError({ code: jiuwenNoExecutionNodeCode, category: 'unavailable',
      safeMessage: '九问企业版暂无可用执行节点。', retryable: false });
  }
  return failed();
}

const quotaError = () => new ApplicationError({ code: 'DEVICE_JIUWEN_TEAM_LIMIT', category: 'unavailable',
  safeMessage: '九问企业版团队名额已满，请释放空闲团队后重试。', retryable: false });

// Only public names and versions leave the device. Never persist gateway credentials or catalog paths.
export async function teamCatalog(destination: Destination, signal = AbortSignal.timeout(5000)) {
  signal.throwIfAborted();
  return new Promise<{ assets: TeamAsset[]; teamQuota?: TeamQuota }>((resolve, reject) => {
    const socket = new WebSocket(destination.url, { headers: destination.headers, maxPayload: 2 ** 21, handshakeTimeout: 5000 });
    const pending = new Map([[randomUUID() as string, 'skills.list'], [randomUUID() as string, 'agent_groups.list']]);
    const quotaId = randomUUID();
    pending.set(quotaId, 'team.quota.get');
    let teamQuota: TeamQuota | undefined;
    let optionalTimeout: ReturnType<typeof setTimeout> | undefined;
    const assets: TeamAsset[] = [];
    let done = false;
    const finish = (error?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(optionalTimeout);
      signal.removeEventListener('abort', abort);
      socket.close();
      if (error) reject(error);
      else resolve({ teamQuota, assets: assets.filter(a => assets.filter(b => a.name === b.name && a.kind === b.kind).length === 1).slice(0, 64) });
    };
    const abort = () => finish(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    socket.on('error', () => finish(failed()));
    socket.on('close', () => finish(failed()));
    socket.once('open', () => {
      for (const [id, method] of pending) socket.send(JSON.stringify({ id, method, type: 'req',
        params: method === 'skills.list' ? { with_installed: true } : {} }));
    });
    socket.on('message', raw => {
      try {
        const frame: Frame = JSON.parse(raw.toString());
        if (frame.type !== 'res' || !frame.id || !pending.has(frame.id)) return;
        if (frame.id === quotaId) {
          pending.delete(quotaId);
          const teams = frame.payload?.teams as Record<string, unknown> | undefined;
          const quota = { used: teams?.used, limit: teams?.limit, observedAt: Date.now() };
          if (frame.ok && isTeamQuota(quota)) teamQuota = quota;
          if (!pending.size) finish();
          return;
        }
        const group = pending.get(frame.id) === 'agent_groups.list';
        pending.delete(frame.id);
        const items = group ? frame.payload?.agentGroups : frame.payload?.skills;
        if (frame.ok && Array.isArray(items)) for (const item of items) {
          if (!item || item.enabled === false || item.installed === false ||
            (group ? item.installed !== true : item.skill_type !== 'swarm_skill')) continue;
          const declarations = group ? item.members : item.roles;
          const roles = Array.isArray(declarations) ? declarations.map(r => ({
            id: r?.id, skills: group ? [] : r?.skills ?? [],
          })) : [];
          if (!group && roles.some(r => !Array.isArray(r.skills) || r.skills.some((s: unknown) =>
            !items.some(entry => entry?.name === s && entry.installed !== false && entry.enabled !== false)))) continue;
          const asset = { ...(roles.length && { roles }), kind: group ? 'agent_group' : 'swarm_skill', name: group ? item.id ?? item.name : item.name,
            ...(item.version && { version: item.version }) };
          if (isTeamAsset(asset)) assets.push(asset);
        }
        if (!pending.size) finish();
        else if (pending.size === 1 && pending.has(quotaId)) optionalTimeout = setTimeout(() => finish(), 750);
      } catch { finish(failed()); }
    });
  });
}

type JiuwenRun = NativeEvaluationTrace & { teamTrace?: ReturnType<typeof encodeTeamHistory> };

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

// Jiuwen's installed Skill library is shared across sessions. Register a private file
// for this session and require the built-in read_file tool to return the complete document.
function sessionSkill(execution: NonNullable<DeviceEvaluationInput['skillExecution']>) {
  const snapshot = execution.skill;
  let entry: string | undefined;
  let verified = false;
  const reads = new Set<string>();
  return {
    prompt(directory: string | undefined, prompt: string) {
      if (!snapshot) return 'Control group. Do not load or read any Skill.\n\n' + prompt;
      if (!directory) throw skillNotVerified();
      entry = join(directory, 'SKILL.md');
      return 'Use only the session Skill "' + snapshot.name + '". First call read_file with file_path ' +
        JSON.stringify(entry) + ' and follow its instructions. Resolve its resources relative to that file. Do not use installed Skills.\n\n' + prompt;
    },
    event(event: string | undefined, payload: Record<string, unknown>) {
      if (event === 'chat.tool_call') {
        const call = asObject(payload.tool_call ?? payload);
        const name = call.name ?? call.tool_name;
        if (name === 'skill_tool' || name === 'skill') throw skillNotVerified();
        if (name !== 'read_file') return;
        const path = asObject(call.arguments).file_path;
        if (typeof path !== 'string' || !/(?:^|[\\/])SKILL\.md$/i.test(path)) return;
        const id = call.tool_call_id ?? call.id;
        if (!entry || path !== entry || typeof id !== 'string' || !id) throw skillNotVerified();
        reads.add(id);
      }
      if (event !== 'chat.tool_result') return;
      const result = asObject(payload.tool_result ?? payload);
      if (result.tool_name === 'skill_tool' || result.tool_name === 'skill') throw skillNotVerified();
      const raw = asObject(result.raw_output ?? result.result);
      const data = asObject(raw.data ?? raw);
      const id = result.tool_call_id;
      if (typeof id !== 'string' || !reads.delete(id)) {
        if (typeof data.file_path === 'string' && /(?:^|[\\/])SKILL\.md$/i.test(data.file_path)) throw skillNotVerified();
        return;
      }
      if (!snapshot || result.tool_name !== 'read_file' || result.success === false || result.is_error ||
          result.status === 'error' || raw.success === false || (data.file_path && data.file_path !== entry)) throw skillNotVerified();
      const markdown = snapshot.files['SKILL.md'];
      // ReadFileTool renders plain text using Python's cat -n format.
      const numbered = markdown.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
        .map((line, i) => String(i + 1).padStart(6) + '\t' + line).join('\n');
      const content = data.content ?? result.rendered_result ?? result.result;
      if (content !== markdown && content !== numbered) throw skillNotVerified();
      verified = true;
    },
    evidence() {
      if (!snapshot) return null;
      if (!verified || reads.size) throw skillNotVerified();
      return { name: snapshot.name, version: snapshot.version,
        contentSha256: createHash('sha256').update(snapshot.files['SKILL.md']).digest('hex') };
    },
  };
}

function runChat(destination: Destination, input: DeviceEvaluationInput, enterpriseId: string | undefined,
  signal: AbortSignal, skillsDir?: string, registerTrace?: (session: string) => Promise<void>) {
  const enterprise = !!enterpriseId;
  const asset = input.collaboration?.assetRef;
  const mode = asset ? 'team' : 'agent';
  signal.throwIfAborted();
  return new Promise<JiuwenRun>((resolve, reject) => {
    const socket = new WebSocket(destination.url, { headers: destination.headers, maxPayload: 1024 * 1024, handshakeTimeout: 10_000 });
    const createId = randomUUID();
    // Shared AgentServers can omit the selected directory identity from telemetry.
    const requestId = enterpriseId ? enterpriseId + '_' + randomUUID() : randomUUID();
    const skill = input.skillExecution && sessionSkill(input.skillExecution);
    const trial = input.collaboration?.trial;
    const snapshot = trial?.skill ?? input.skillExecution?.skill;
    const remote = enterprise || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(destination.url).hostname);
    const uploads = remote && snapshot ? Object.entries(snapshot.files) : [];
    let pending: { id: string; path: string; filename: string; size: number } | undefined;
    let directory = !remote && snapshot && skillsDir ? join(skillsDir, snapshot.name) : undefined;
    let sessionId = '';
    let started = false;
    let done = false;
    let finalText = '';
    let poll: ReturnType<typeof setTimeout> | undefined;
    let metadataId: string | undefined;
    let historyId: string | undefined;
    let teamName = '';
    let latest = 0;
    let historyText = '';
    let teamHistoryId: string | undefined;
    let evidenceReads = 0;
    let observed: JiuwenRun['teamTrace'];
    const readHistory = () => {
      if (done || signal.aborted) return;
      teamHistoryId = randomUUID();
      evidenceReads++;
      send(teamHistoryId, 'team.history.get', { session_id: sessionId, limit: 1000 });
    };
    let evidenceTimer: ReturnType<typeof setTimeout> | undefined;
    const send = (id: string, method: string, params: Record<string, unknown>) => {
      socket.send(JSON.stringify({ type: 'req', id, method, params }));
    };
    // A remote AgentServer cannot read the paired client's filesystem. Use only
    // authenticated session uploads, never the gateway's shared skills.import API.
    const start = () => {
      const file = uploads.shift();
      if (file && snapshot) {
        const [name, content] = file;
        if (!content) throw skillNotVerified();
        const path = 'agent/sessions/' + sessionId + '/uploads/' + requestId + '/' + snapshot.name + '/' + name;
        pending = { id: randomUUID(), path, filename: name, size: Buffer.byteLength(content) };
        send(pending.id, 'file.upload_chunk', { session_id: sessionId, upload_id: pending.id,
          target_rel_path: path, data: Buffer.from(content).toString('base64'), final: true });
        return;
      }
      started = true;
      if (trial && !directory) throw skillNotVerified();
      const content = trial ? [
        input.prompt, '',
        '集群复测加载约定优先于上文的加载方式，原有分工和业务要求保持不变。',
        trial.member === 'leader' ? '团长在分派任务前先执行以下约定。' :
          '团长必须把下列约定原样写入 ' + JSON.stringify(trial.member) + ' 的任务描述中，不要转发旧加载指令。其他成员不变。',
        '你唯一可用的 ' + JSON.stringify(trial.skill.name) + ' 已提供在本次会话内。' +
          '只调用一次 read_file 读取 file_path=' + JSON.stringify(directory + '/SKILL.md') +
          ' 并按其内容执行。禁止调用 skill_tool 或 skill 加载同名技能，禁止比较其他版本。' +
          '附属资源相对此目录解析。禁止安装或修改共享 Skill。',
      ].join('\n') : skill?.prompt(directory, input.prompt) ?? input.prompt;
      send(requestId, 'chat.send', { session_id: sessionId, content,
        mode, ...(asset?.kind === 'agent_group' ? { agent_group_name: asset.name } :
          asset ? { skills: [...new Set([asset.name, ...asset.roles?.flatMap(r => r.skills) ?? []])] } : {}),
        ...(input.model && { model_name: input.model }) });
    };
    const finish = (error?: unknown, reference?: JiuwenRun, graceful = false) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      clearTimeout(poll);
      clearTimeout(evidenceTimer);
      if (graceful) socket.close();
      else socket.terminate();
      if (trial && reference && !reference.teamTrace) reject(skillNotVerified());
      else if (reference) resolve(reference);
      else reject(error ?? failed());
    };
    // Enterprise may acknowledge submission and run the team on a separate stream.
    // Its internal leader request IDs differ from the originating chat.send ID.
    const quotaReached = (content: unknown) => typeof content === 'string' && /一个用户最多有\s*\d+\s*个团队|QUOTA_EXCEEDED/.test(content);
    const checkStatus = () => {
      if (done || metadataId || historyId || evidenceReads) return;
      metadataId = randomUUID();
      send(metadataId, 'session.get_metadata', { session_id: sessionId });
    };
    const deferredFrame = (frame: Frame) => {
      const p = frame.payload;
      if (metadataId && frame.type === 'res' && frame.id === metadataId) {
        metadataId = undefined;
        const origin = p?.delivery_context as Record<string, unknown> | undefined;
        if (!frame.ok || p?.session_id !== sessionId || typeof p.mode !== 'string' || !/^team(\.|$)/.test(p.mode) ||
          (origin?.source_request_id && origin.source_request_id !== requestId)) {
          finish(failed());
        } else if (p.is_processing === true || p.status === 'running') {
          poll = setTimeout(checkStatus, 2000);
        } else if (p.is_processing === false && p.status === 'idle' && origin?.session_id === sessionId &&
          origin.source_request_id === requestId) {
          // An idle session with no team may carry a quota notice in its history.
          teamName = typeof p.team_name === 'string' && (asset?.kind !== 'agent_group' ||
            p.agent_group_name === asset.name) ? p.team_name : '';
          historyId = randomUUID();
          send(historyId, 'history.get', { session_id: sessionId, limit: 50 });
        } else finish(failed());
        return true;
      }
      if (teamHistoryId && frame.id === teamHistoryId && frame.type === 'res' && asset) {
        const teamTrace = frame.ok && p?.session_id === sessionId && !p.has_more && Array.isArray(p.records) ?
          encodeTeamHistory(p.records, { session: sessionId, request: requestId, team: teamName,
            traceId: input.traceId, rootId: input.spanId, prompt: input.prompt, asset: asset.name, source: asset.kind,
            roles: asset.roles, ...(trial && directory && { trial: { ...trial, directory } }), leaderTime: latest }) : undefined;
        teamHistoryId = undefined;
        // Allow events committed just after the leader reply to settle. Re-read only this
        // session, never replay a turn or combine unrelated snapshots.
        const spans = teamTrace?.resourceSpans[0].scopeSpans[0].spans;
        const previous = observed?.resourceSpans[0].scopeSpans[0].spans;
        if (spans && (!previous || previous.every(s => spans.some(next => next.spanId === s.spanId)))) observed = teamTrace;
        // Never use an earlier successful read if the final history contradicts it.
        if (trial) observed = teamTrace;
        const missing = !spans || asset.roles?.some(role => !spans.some(s => s.name === 'invoke_agent ' + role.id));
        if (frame.ok && p?.session_id === sessionId && !p.has_more && (evidenceReads === 1 || missing && evidenceReads < 3)) {
          poll = setTimeout(readHistory, evidenceReads * 400);
        } else finish(undefined, { sessionId, requestId, text: historyText, teamTrace: observed });
        return true;
      }
      if (!historyId) return false;
      if (frame.type === 'res' && frame.id === historyId && !frame.ok) { finish(failed()); return true; }
      if (frame.type !== 'event' || frame.event !== 'history.message' || p?.session_id !== sessionId || p.subagent_id) return false;
      if (p.error) { finish(failed()); return true; }
      const message = p.message as Record<string, unknown> | undefined;
      if (message?.event_type === 'chat.notice' && quotaReached(message.content)) { finish(quotaError()); return true; }
      if (teamName && message?.role === 'leader' && message.team_id === teamName && message.event_type === 'chat.final' &&
        !message.parent_team_id && typeof message.timestamp === 'number' && message.timestamp > latest &&
        typeof message.content === 'string' && message.content.trim()) {
        latest = message.timestamp;
        historyText = message.content.slice(0, 16000);
      }
      if (p.status === 'done') {
        if (!historyText) finish(failed());
        else {
          historyId = undefined;
          readHistory();
          // Older gateways may only provide native OTLP.
          evidenceTimer = setTimeout(() => finish(undefined, { sessionId, requestId, text: historyText, teamTrace: observed }), 4000);
        }
      }
      return true;
    };
    let cancelId: string | undefined;
    const abort = () => {
      if (sessionId && socket.readyState === WebSocket.OPEN) {
        if (asset) {
          clearTimeout(poll);
          clearTimeout(evidenceTimer);
          cancelId = randomUUID();
          // Keep the channel alive for the gateway acknowledgement, bounded even on disconnect.
          evidenceTimer = setTimeout(() => finish(signal.reason), 5000);
          send(cancelId, 'chat.interrupt', { session_id: sessionId, mode: 'team', intent: 'cancel' });
          return;
        }
        send(randomUUID(), enterprise ? 'chat.cancel' : 'chat.interrupt',
          { session_id: sessionId, ...(enterprise && { intent: 'cancel', wait_for_stop: false }) });
        finish(signal.reason, undefined, true);
        return;
      }
      finish(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    socket.on('error', () => finish(failed()));
    socket.on('close', () => finish(failed()));
    socket.once('open', () => send(createId, 'session.create', {
      mode, persist_session: false, title: 'Agent Insight evaluation', create_token: randomUUID(),
    }));
    socket.on('message', async raw => {
      if (done) return;
      try {
        const data: Frame = JSON.parse(raw.toString());
        const payload = data.payload;
        if (signal.aborted) {
          if (cancelId && data.type === 'res' && data.id === cancelId) finish(signal.reason, undefined, true);
          return;
        }
        if (asset && sessionId && deferredFrame(data)) return;
        if (!sessionId && data.type === 'res' && data.id === createId) {
          const id = payload?.session_id ?? payload?.sessionId;
          if (!data.ok) { finish(sessionCreateFailure(data, enterprise)); return; }
          if (!validId(id)) { finish(failed()); return; }
          sessionId = id;
          // Register before even the first Skill upload. A cancelled or rejected registration must not send chat.
          if (registerTrace) await registerTrace(id);
          if (!done && !signal.aborted) start();
        } else if (pending && data.type === 'res' && data.id === pending.id) {
          const path = payload?.path;
          if (!data.ok || typeof path !== 'string' || !path.startsWith('/') || !path.endsWith('/' + pending.path) ||
              payload?.size !== pending.size || payload.upload_id !== pending.id || payload.final !== true) throw skillNotVerified();
          const root = path.slice(0, -pending.filename.length - 1);
          if (directory && root !== directory) throw skillNotVerified();
          directory = root;
          pending = undefined;
          start();
        } else if (data.type === 'res' && data.id === requestId && !data.ok) {
          finish(failed());
        } else if (started && data.type === 'event' && payload?.session_id === sessionId &&
            ((!skill && !enterprise) || !payload.request_id || payload.request_id === requestId)) {
          if (data.event === 'chat.error' || data.event === 'execution.error') { finish(failed(payload.error ?? payload)); return; }
          skill?.event(data.event, payload);
          const content = payload.content ?? payload.text;
          if (asset) {
            const event = payload.event_type ?? data.event;
            if (event === 'chat.notice' && quotaReached(content)) { finish(quotaError()); return; }
            if (event === 'team.error' || payload.error != null) { finish(failed(payload.error)); return; }
            if (payload.parent_team_id || payload.subagent_id || ['teammate', 'team_member'].includes(String(payload.role)) ||
              payload.agent_role === 'team_member') return;
            if (event === 'chat.processing_status_deferred') {
              if (!poll) poll = setTimeout(checkStatus, 500);
              return;
            }
            if (poll) return;
            if (data.event === 'chat.final' && (event === 'chat.final' || event === 'message') &&
                typeof content === 'string' && content.trim()) finalText = content.slice(0, 16000);
            if (event === 'chat.processing_status' && payload.is_processing === false) {
              if (trial) checkStatus();
              else if (finalText) finish(undefined, { sessionId, requestId, text: finalText });
              else finish(failed());
            }
            return;
          }
          if (data.event === 'chat.delta' && typeof content === 'string') finalText = (finalText + content).slice(0, 16_000);
          if (data.event === 'chat.final' && payload.event_type !== 'runtime.accepted') {
            if (payload.error != null) { finish(failed(payload.error)); return; }
            const text = typeof content === 'string' && content.trim() ? content.slice(0, 16_000) : finalText;
            const id = validId(payload.request_id) ? payload.request_id : requestId;
            finish(undefined, { sessionId, ...(enterprise && { requestId: id }), text, ...(skill && { skillEvidence: skill.evidence() }) });
          }
        }
      } catch (error) { finish(error instanceof ApplicationError ? error : failed()); }
    });
  });
}

export function createNativeJiuwenEvaluationRuntime(harborScript: string | undefined, harbor: NativeTrialProvider,
  config?: { url: string; projectId: string }) {
  return {
    async execute(input: DeviceEvaluationInput, signal?: AbortSignal) {
      let deadline: AbortSignal | undefined;
      const agent = input.runtime?.agent ?? '';
      const enterprise = isEnterpriseEvaluationAgent(agent);
      try {
        let destination: Destination;
        let enterpriseId: string | undefined;
        if (enterprise) {
          const id = agent === 'jiuwenswarm-enterprise' ? process.env.INSIGHT_HARBOR_ENTERPRISE_AGENT : agent;
          if (!id || !harborScript) throw failed();
          const { enterpriseWs } = createRequire(resolvePath(harborScript))(resolvePath(dirname(harborScript), 'enterprise-control.cjs')) as {
            enterpriseWs: { resolve(id: string): Promise<Destination> };
          };
          destination = await enterpriseWs.resolve(id);
          enterpriseId = id;
        } else {
          const url = personalJiuwenEndpoint();
          if (!url) throw failed();
          destination = { url };
        }
        if (input.collaboration !== undefined) {
          if (!enterprise || !isTeamCommand(input.collaboration)) throw failed();
          deadline = AbortSignal.timeout(input.timeoutMs);
          const active = signal ? AbortSignal.any([deadline, signal]) : deadline;
          const { assets, teamQuota } = await teamCatalog(destination, AbortSignal.any([active, AbortSignal.timeout(8000)]));
          if (!matchesTeamAsset(assets, input.collaboration.assetRef)) throw failed();
          if (teamQuota && teamQuota.used >= teamQuota.limit) throw quotaError();
          const { teamTrace, ...nativeTrace } = await runChat(destination, input, enterpriseId, active);
          return { nativeTrace, ...(teamTrace && { teamTrace }) };
        }
        const runtime = await harbor(signal ?? new AbortController().signal);
        deadline = AbortSignal.timeout(input.timeoutMs);
        const active = signal ? AbortSignal.any([deadline, signal]) : deadline;
        return await runNativeTrial(runtime, input, {
          harness: enterprise ? harborHarness.enterprise : harborHarness.jiuwen,
          options: { device_agent: agent }, model: input.model,
        }, async (args, _cwd, prompt, abort, skillsDir) => {
          if (args[0] !== agent || args[1] !== (input.model ?? '')) throw failed();
          const token = enterprise && config && enterpriseTraceToken(config, process.env.DEVICE_HARBOR_CAPTURE_KEY);
          const register = token ? async (session: string) => {
            const result = await probeCommand(runtime.python, ['-B', '-m', 'enterprise_rail.client_config', session, enterpriseId!], {
              cwd: dirname(harborScript!), signal: abort, timeout: 8000,
              env: { HOME: process.env.HOME, PATH: process.env.PATH, AGENT_INSIGHT_HOME: process.env.AGENT_INSIGHT_HOME,
                AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG: process.env.AGENT_INSIGHT_HARBOR_ENTERPRISE_CONFIG,
                AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG: process.env.AGENT_INSIGHT_JIUWEN_ENTERPRISE_CONFIG,
                INSIGHT_HARBOR_TRACE_TOKEN: token },
            });
            if (result !== 'registered') throw failed();
          } : undefined;
          const nativeTrace = await runChat(destination, { ...input, prompt }, enterpriseId, abort, skillsDir, register);
          return { text: nativeTrace.text, nativeTrace };
        }, active);
      } catch (error) {
        signal?.throwIfAborted();
        if (deadline?.aborted) throw new ApplicationError({ code: 'DEVICE_JIUWEN_TIMEOUT', category: 'unavailable',
          safeMessage: 'JiuwenSwarm 作答超时。', retryable: true });
        if (error instanceof ApplicationError) throw error;
        throw failed();
      }
    },
  };
}

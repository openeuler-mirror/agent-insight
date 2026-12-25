import type { ApiError } from '../common/errors/safe-error';
import type { Envelope } from './schemas/messages';

export const deviceEvaluationKind = 'evaluation.execute';
// Older clients must never execute a team command as an ordinary Agent.
export const teamDeviceEvaluationVersion = '5';
export interface TeamQuota {
  readonly used: number;
  readonly limit: number;
  readonly observedAt: number;
}
export function isTeamQuota(value: unknown): value is TeamQuota {
  const q = value as Partial<TeamQuota> | undefined;
  return !!q && typeof q === 'object' && Object.keys(q).length === 3 &&
    [q.used, q.limit, q.observedAt].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
}
// The enterprise keeps each new team until its owner explicitly releases it.
// Never assume capacity is recycled between sequential cases.
export function availableTeams(quota?: TeamQuota, now = Date.now()) {
  if (!quota || quota.observedAt > now + 5000 || now - quota.observedAt > 120000) return;
  return Math.max(0, quota.limit - quota.used);
}

export interface TeamAsset {
  readonly kind: 'swarm_skill' | 'agent_group';
  readonly name: string;
  readonly version?: string;
  readonly roles?: readonly { id: string; skills: readonly string[] }[];
}
export interface TeamExecution {
  readonly mode: 'team';
  readonly assetRef: TeamAsset;
}
export function isTeamAsset(value: unknown): value is TeamAsset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const asset = value as Partial<TeamAsset>;
  const safeName = (name: unknown) => typeof name === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,127}$/u.test(name) && name.trim() === name;
  return Object.keys(value).every(k => ['name', 'kind', 'version', 'roles'].includes(k)) &&
    (asset.roles === undefined || Array.isArray(asset.roles) && asset.roles.length > 0 && asset.roles.length <= 32 &&
      asset.roles.every(r => r && typeof r === 'object' && Object.keys(r).length === 2 && safeName(r.id) &&
        Array.isArray(r.skills) && r.skills.length <= 32 && r.skills.every(safeName)) &&
      new Set(asset.roles.map(r => r.id)).size === asset.roles.length) &&
    (asset.kind === 'swarm_skill' || asset.kind === 'agent_group') &&
    safeName(asset.name) && (asset.version === undefined ||
      typeof asset.version === 'string' && /^[a-zA-Z0-9._+-]{1,64}$/.test(asset.version));
}
export function isTeamExecution(value: unknown): value is TeamExecution {
  const team = value as Partial<TeamExecution> | undefined;
  return !!team && team.mode === 'team' && Object.keys(team).length === 2 && isTeamAsset(team.assetRef);
}
export function matchesTeamAsset(assets: readonly TeamAsset[] | undefined, selected: TeamAsset) {
  return assets?.filter(a => a.kind === selected.kind && a.name === selected.name &&
    a.version === selected.version && JSON.stringify(a.roles?.map(r => [r.id, r.skills])) ===
      JSON.stringify(selected.roles?.map(r => [r.id, r.skills]))).length === 1;
}
export const nativeDeviceEvaluationVersion = '2';
export const skillDeviceEvaluationVersion = '3';
export const conversationDeviceEvaluationVersion = '4';
export const jiuwenNoExecutionNodeCode = 'DEVICE_JIUWEN_NO_NODE';
export const deviceExecutionFailures = {
  DEVICE_MODEL_TLS_FAILED: '模型服务证书验证失败，请检查设备信任的证书和模型地址。',
  DEVICE_MODEL_CONNECTION_FAILED: '设备无法连接模型服务，请检查模型地址及设备网络。',
  DEVICE_JIUWEN_TEAM_LIMIT: '九问企业版团队名额已满，请释放空闲团队后重试。',
  DEVICE_JIUWEN_FAILED: 'JiuwenSwarm 未能完成作答，请检查客户端的模型和网关状态。',
  DEVICE_OPENCODE_AGENT_UNAVAILABLE: '无法读取所选 OpenCode Agent，请检查设备上的 Agent 配置及 OpenCode 服务状态。',
  DEVICE_OPENCODE_FAILED: 'OpenCode 未能完成会话，请检查设备上的运行配置及工具权限。',
  DEVICE_OPENCODE_TRACE_UNAVAILABLE: '未采集到完整的 OpenCode Trace，请检查设备上的采集器及会话状态。',
  DEVICE_OPENCODE_TRACE_TOO_LARGE: '设备采集的 OpenCode Trace 超出大小限制。',
  DEVICE_OPENCODE_TIMEOUT: '设备上的 OpenCode 执行超时。',
  DEVICE_JIUWEN_TIMEOUT: '设备上的 JiuwenSwarm 执行超时。',
} as const;

export interface ExecutionConversation {
  readonly version: 1;
  readonly turns: readonly { readonly id: string; readonly input: string }[];
}

export function isExecutionConversation(value: unknown): value is ExecutionConversation {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key !== 'version' && key !== 'turns')) return false;
  const { version, turns } = value as Partial<ExecutionConversation>;
  if (version !== 1 || !Array.isArray(turns) || turns.length < 2 || turns.length > 20) return false;
  return turns.every(turn => turn && Object.keys(turn).every(key => key === 'id' || key === 'input')
    && typeof turn.id === 'string' && turn.id.trim() && turn.id.length <= 100
    && typeof turn.input === 'string' && turn.input.trim() && !turn.input.includes('\0') && turn.input.length <= 20000)
    && new Set(turns.map(turn => turn.id)).size === turns.length;
}
export const maximumSkillSnapshotBytes = 64 * 1024;
export const maximumDeviceEvaluationResultBytes = 2 * 1024 ** 2;
export const maximumDeviceEvaluationTraceSpans = 1024;

export function isOpenCodeAgentId(agent: string) {
  return agent !== 'opencode' && !agent.startsWith('opencode-host.') && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,113}$/.test(agent);
}

export function isEnterpriseEvaluationAgent(agent: string) {
  return agent === 'jiuwenswarm-enterprise' || /^jiuwen-ee-[0-9a-f]{32}$/.test(agent);
}

export type NativeEvaluationAgent = { platform: 'xiaoo'; agent: 'xiaoo' } |
  { platform: 'opencode' | 'openjiuwen'; agent: string };

export function isNativeEvaluationAgent(value: unknown): value is NativeEvaluationAgent {
  if (!value || typeof value !== 'object') return false;
  const { platform, agent } = value as Partial<NativeEvaluationAgent>;
  return typeof agent === 'string' && (
    (platform === 'xiaoo' && agent === 'xiaoo') ||
    (platform === 'opencode' && isOpenCodeAgentId(agent)) ||
    (platform === 'openjiuwen' && (agent === 'jiuwenswarm' || isEnterpriseEvaluationAgent(agent))));
}

export interface NativeEvaluationTrace {
  readonly sessionId: string;
  readonly requestId?: string;
  readonly text: string;
}

export interface DeviceSkillSnapshot {
  readonly name: string;
  readonly version: number;
  readonly files: Readonly<Record<string, string>>;
}

export interface DeviceSkillExecution {
  readonly skill: DeviceSkillSnapshot | null;
}

export function isDeviceSkillExecution(value: unknown): value is DeviceSkillExecution {
  if (!value || typeof value !== 'object') return false;
  const skill = (value as Partial<DeviceSkillExecution>).skill;
  if (skill === null) return true;
  if (!skill || typeof skill.name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(skill.name) ||
      !Number.isSafeInteger(skill.version) || skill.version < 0 || skill.version > 2147483647 ||
      !skill.files || typeof skill.files !== 'object' || Array.isArray(skill.files) ||
      typeof skill.files['SKILL.md'] !== 'string' || !skill.files['SKILL.md'].trim()) return false;
  const names = new Set<string>();
  for (const [path, content] of Object.entries(skill.files)) {
    if (typeof content !== 'string' || path.length > 512 ||
        path.split('/').some(part => !part || part.length > 255 || /[\\<>:"|?*\x00-\x1f]|[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) return false;
    const key = path.toLowerCase();
    if (names.has(key)) return false;
    names.add(key);
  }
  return names.size <= 1000 && Buffer.byteLength(JSON.stringify(skill.files)) <= maximumSkillSnapshotBytes;
}

export interface DeviceEvaluationInput {
  readonly collaboration?: TeamExecution;
  readonly runId: string;
  readonly caseId: string;
  readonly prompt: string;
  readonly timeoutMs: number;
  readonly parallelCases?: true;
  readonly conversation?: ExecutionConversation;
  readonly model?: string;
  readonly runtime?: NativeEvaluationAgent;
  readonly skillExecution?: DeviceSkillExecution;
  readonly traceId: string;
  readonly spanId: string;
}

export interface DeviceEvaluationCommand extends Envelope {
  readonly attempt: number;
  readonly input: DeviceEvaluationInput;
}

export type DeviceEvaluationResult = {
  readonly messageId: string;
  readonly attempt: number;
} & (
  | { readonly outcome: 'processed'; readonly trace: unknown }
  | { readonly outcome: 'processed'; readonly nativeTrace: NativeEvaluationTrace }
  | { readonly outcome: 'failed'; readonly error: ApiError }
);

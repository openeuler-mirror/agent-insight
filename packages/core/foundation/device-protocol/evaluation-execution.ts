import type { ApiError } from '../common/errors/safe-error';
import type { Envelope } from './schemas/messages';

export const deviceEvaluationKind = 'evaluation.execute';
// Keep Harbor Trials and enterprise team commands on separate delivery channels.
export const harborDeviceEvaluationVersion = '5';
export const teamDeviceEvaluationVersion = '6';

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
// A cached directory keeps the time of its last successful read, even across retries.
export const teamCatalogLifetimeMs = 5 * 60_000;
export type TeamCatalogSync = Record<TeamAsset['kind'],
  { state: 'ready' | 'cached'; observedAt: number; total?: number } | { state: 'failed' }>;

export function isTeamCatalogSync(value: unknown): value is TeamCatalogSync {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) return false;
  const { swarm_skill, agent_group } = value as Partial<TeamCatalogSync>;
  return [swarm_skill, agent_group].every(row => row && typeof row === 'object' && !Array.isArray(row) &&
    (row.state === 'failed' ? Object.keys(row).length === 1 :
      (row.state === 'ready' || row.state === 'cached') && Object.keys(row).length === (row.total === undefined ? 2 : 3) &&
      (row.total === undefined || Number.isSafeInteger(row.total) && row.total > 0) &&
      Number.isSafeInteger(row.observedAt) && row.observedAt >= 0));
}

export function currentTeamDirectory(row: TeamCatalogSync[TeamAsset['kind']], now = Date.now()) {
  return row.state !== 'failed' && row.observedAt <= now + 5000 && now - row.observedAt < teamCatalogLifetimeMs;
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
/** Only internal replay commands carry a private package. Public experiment drafts use isTeamExecution. */
export interface TeamTrial {
  readonly member: string;
  readonly skill: DeviceSkillSnapshot;
}
export function isTeamCommand(value: unknown): value is TeamExecution & { trial?: TeamTrial } {
  if (isTeamExecution(value)) return true;
  if (!value || typeof value !== 'object') return false;
  const { trial, ...selection } = value as TeamExecution & { trial?: TeamTrial };
  return isTeamExecution(selection) && !!trial && Object.keys(trial).length === 2 &&
    typeof trial.member === 'string' && /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,127}$/u.test(trial.member) &&
    !!trial.skill && isDeviceSkillExecution({ skill: trial.skill });
}
export function matchesTeamAsset(assets: readonly TeamAsset[] | undefined, selected: TeamAsset) {
  return assets?.filter(a => a.kind === selected.kind && a.name === selected.name &&
    a.version === selected.version && JSON.stringify(a.roles?.map(r => [r.id, r.skills])) ===
      JSON.stringify(selected.roles?.map(r => [r.id, r.skills]))).length === 1;
}

export interface EvaluationCapabilities {
  readonly skillSnapshot: boolean;
  readonly parallelSkillCases?: boolean;
  readonly multiTurn: boolean;
  readonly xiaooSkillSnapshot?: boolean;
  readonly jiuwenSkillSnapshot?: boolean;
}

export function evaluationCapabilities(inventory: unknown): EvaluationCapabilities {
  const flags = inventory as Partial<EvaluationCapabilities> | undefined;
  return { skillSnapshot: flags?.skillSnapshot === true, multiTurn: flags?.multiTurn === true,
    ...(flags?.parallelSkillCases === true && { parallelSkillCases: true }),
    ...(flags?.xiaooSkillSnapshot === true && { xiaooSkillSnapshot: true }),
    ...(flags?.jiuwenSkillSnapshot === true && { jiuwenSkillSnapshot: true }) };
}

export function supportsDeviceSkill(flags: EvaluationCapabilities, platform?: string) {
  return platform === 'opencode' && flags.skillSnapshot ||
    platform === 'xiaoo' && flags.xiaooSkillSnapshot === true ||
    platform === 'openjiuwen' && flags.jiuwenSkillSnapshot === true;
}

export const harborPreparationTimeoutMs = 60_000;
export const jiuwenNoExecutionNodeCode = 'DEVICE_JIUWEN_NO_NODE';
export const deviceExecutionFailures = {
  DEVICE_SKILL_ISOLATION_UNAVAILABLE: '设备无法准备 Skill 隔离环境，请检查 OpenCode 配置和临时目录权限。',
  DEVICE_HARBOR_BOOTSTRAP_UNAVAILABLE: '设备上的 Harbor 不可用，请重新执行客户端安装命令。',
  DEVICE_HARBOR_INSTALL_FAILED: '设备安装 Harbor 失败，请检查软件源、网络和目录写入权限。',
  DEVICE_HARBOR_PREPARATION_UNAVAILABLE: '设备缺少 Harbor 执行脚本，请更新客户端。',
  DEVICE_MODEL_TLS_FAILED: '模型服务证书验证失败，请检查设备信任的证书和模型地址。',
  DEVICE_MODEL_CONNECTION_FAILED: '设备无法连接模型服务，请检查模型地址及设备网络。',
  DEVICE_JIUWEN_TEAM_LIMIT: '九问企业版团队名额已满，请释放空闲团队后重试。',
  DEVICE_SKILL_NOT_VERIFIED: '未能验证本次评测的 Skill 加载记录，请检查所选版本、工具和采集配置。',
  DEVICE_JIUWEN_OUTPUT_TOO_LARGE: '集群交付超过 512 KiB，无法完整回传。请缩小单个用例的输出。',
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
export const maximumTeamAnswerBytes = 512 * 1024;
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

// Trusted import paths used by the device launcher and receipt validator.
export const harborHarness = {
  opencode: 'opencode_v2:OpenCodeMounted',
  xiaoo: 'xiaoo_agent:XiaoO',
  jiuwen: 'jiuwen_agent:JiuwenSwarm',
  enterprise: 'jiuwen_enterprise_agent:JiuwenEnterprise',
} as const;

export interface NativeEvaluationTrace {
  /** v6 only. A verified delivery may need native evidence when history is not available. */
  readonly teamEvidence?: 'native' | 'unavailable';
  readonly sessionId: string;
  readonly skillEvidence?: { name: string; version: number; contentSha256: string } | null;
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

/** Only answer evidence may cross the device boundary. No executable files or client paths. */
export interface DeviceSourceTrial {
  readonly result: Record<string, unknown>;
  readonly manifest: readonly Record<string, unknown>[];
  readonly answerSha256: string;
}

export interface DeviceEvaluationInput {
  readonly collaboration?: TeamExecution & { readonly trial?: TeamTrial };
  readonly executionMode?: 'harbor';
  readonly runId: string;
  readonly caseId: string;
  readonly prompt: string;
  readonly timeoutMs: number;
  readonly parallelCases?: true;
  /** Report local durability separately from the full RESULT upload. */
  readonly reportAnswerSaved?: true;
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
  | { readonly outcome: 'processed'; readonly sourceTrial?: DeviceSourceTrial; readonly trace: unknown }
  | { readonly outcome: 'processed'; readonly sourceTrial?: DeviceSourceTrial; readonly nativeTrace: NativeEvaluationTrace }
  | { readonly outcome: 'failed'; readonly error: ApiError }
);

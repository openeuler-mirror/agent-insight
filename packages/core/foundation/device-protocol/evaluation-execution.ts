import type { ApiError } from '../common/errors/safe-error';
import type { Envelope } from './schemas/messages';

export const deviceEvaluationKind = 'evaluation.execute';
export const nativeDeviceEvaluationVersion = '2';
export const skillDeviceEvaluationVersion = '3';
export const conversationDeviceEvaluationVersion = '4';
export const jiuwenNoExecutionNodeCode = 'DEVICE_JIUWEN_NO_NODE';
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

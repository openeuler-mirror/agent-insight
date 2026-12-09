import type { ApiError } from '../common/errors/safe-error';
import type { Envelope } from './schemas/messages';

export const deviceEvaluationKind = 'evaluation.execute';
export const nativeDeviceEvaluationVersion = '2';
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

export interface DeviceEvaluationInput {
  readonly runId: string;
  readonly caseId: string;
  readonly prompt: string;
  readonly timeoutMs: number;
  readonly model?: string;
  readonly runtime?: NativeEvaluationAgent;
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

import type { CallContext, WorkspaceContext } from '../common/context/call-context';
import type { Envelope } from '../device-protocol';

export type FaultStatus = 'queued' | 'collecting' | 'running' | 'completed' | 'failed' | 'stopped';
export interface FaultFixture {
  id: string; name: string; labelZh: string; labelEn: string; description: string; skillName: string; platforms: string[];
}
export interface FaultItem { fault: string; submode: string | null }
export interface FaultTaskDraft {
  name?: string; platform: string; agent: string; model?: string | null; prompt?: string; timeoutSeconds?: number; items: FaultItem[];
  workspace?: string;
}
export interface FaultTaskSummary {
  task_id: string; id: string; name: string; status: FaultStatus; platform: string; agent: string; model: string | null;
  prompt?: string; items: FaultItem[];
  progress: { total: number; queued: number; running: number; completed: number; failed: number; judge_skipped: number; stopped: number };
  created_at: string; updated_at: string; started_at: string | null; finished_at: string | null;
}
export interface FaultTaskDetail extends FaultTaskSummary {
  runs: { run_id: string; fault: string; submode: string | null; status: FaultStatus; outcome?: string; error?: string }[];
}
export interface WorkerContext { projectId: string; workerId: string; requestId: string }
export interface WorkClaim {
  runId: string; taskKey: string; platform: string; agent: string; fault: string; submode: string | null; prompt: string;
  model: string | null; workspaceLogical: string; timeoutSeconds: number | null; stopRequested: boolean; leaseToken?: string;
  leaseMs?: number;
}
export interface WorkerStop { type: 'stop'; runId: string }
export interface FaultObservedEvidence {
  model: string | null;
  interactions: { role: string; content: string }[];
  rasMarkers: Record<string, unknown>[];
}
export interface WorkerPlatform {
  ready: boolean;
  agents: { id: string; label: string }[];
  models: { id: string; label: string }[];
}
export interface WorkerHeartbeat {
  hostname?: string; version?: string;
  inventory?: Record<string, WorkerPlatform>;
  active?: readonly { runId: string; leaseToken: string }[];
}
export interface FaultRasReportEvent {
  deliveryId: string;
  type: 'anomaly' | 'action_result';
  ts: string;
  anomalyKind?: string;
  severity?: string;
  summary?: string;
  actionTypes?: string;
  payload?: unknown;
}
export interface FaultProgress {
  taskId?: string; fault?: string; framework?: string; allowPartial?: boolean; stopped?: boolean; failed?: boolean;
  leaseToken?: string; sessionId?: string; faultActivated?: boolean; sessionAligned?: boolean;
  interactions?: readonly { role: string; content: string }[];
  markers?: readonly Record<string, unknown>[];
  rasEvents?: readonly FaultRasReportEvent[];
  judge?: { outcome: string; faultContainmentStatus: string; reason: string };
}

export type FaultDeviceInput = Omit<WorkClaim, 'leaseToken' | 'leaseMs' | 'stopRequested' | 'timeoutSeconds'> & {
  timeoutSeconds: number;
};
export interface FaultDeviceCommand extends Envelope {
  readonly type: 'fault.execute';
  readonly version: '1';
  readonly attempt: number;
  readonly input: FaultDeviceInput;
}
export interface FaultDeviceGateway {
  register(context: WorkspaceContext, deviceId: string, heartbeat: WorkerHeartbeat): Promise<void>;
  refresh(context: WorkspaceContext, devices: readonly { clientId: string; ownerId: string }[]): Promise<void>;
  readyOwners(context: WorkspaceContext, ownerIds: readonly string[]): Promise<readonly string[]>;
  claim(context: WorkspaceContext, deviceId: string): Promise<FaultDeviceCommand | null>;
  acknowledge(context: WorkspaceContext, deviceId: string, messageId: string, input: { attempt: number; receivedDigest: string }):
    Promise<{ state: 'received' | 'processed' | 'failed' }>;
  complete(context: WorkspaceContext, deviceId: string, messageId: string, input: { attempt: number; result: FaultProgress }):
    Promise<{ ok: true; status: FaultStatus; runId: string }>;
  stops(context: WorkspaceContext, deviceId: string): Promise<{ messageId: string; attempt: number }[]>;
}

export interface FaultInjectionService {
  readonly device?: FaultDeviceGateway;
  setupInstructions(context: CallContext): Promise<string>;
  catalog(context: CallContext, platform?: string): Promise<FaultFixture[]>;
  readSkill(context: CallContext, name: string): Promise<{ name: string; skillName: string; filename: string; content: string }>;
  health(context: CallContext): Promise<{
    ok: true; needsWorker: boolean; workers: { workerId: string; hostname: string | null; lastSeenAt: string; version: string | null }[];
    platforms: { id: string; label: string; readiness: 'ready' | 'not_ready'; executable: null; preflight_errors: string[] }[];
  }>;
  inventory(context: CallContext, platform: string): Promise<{
    platform: string; source: 'worker'; workerId: string; lastSeenAt: string;
    agents: { id: string; label: string }[]; models: { id: string; label: string }[];
  }>;
  createTask(context: CallContext, draft: FaultTaskDraft): Promise<{ task: FaultTaskSummary; async: true; needsWorker: boolean }>;
  listTasks(context: CallContext, status?: FaultStatus): Promise<FaultTaskSummary[]>;
  getTask(context: CallContext, id: string): Promise<FaultTaskDetail>;
  rerunTask(context: CallContext, id: string, timeoutSeconds?: number): Promise<{ task: FaultTaskSummary; needsWorker: boolean }>;
  stopTasks(context: CallContext, ids: readonly string[]): Promise<number>;
  deleteTasks(context: CallContext, ids: readonly string[]): Promise<number>;
  heartbeat(context: WorkerContext, input: WorkerHeartbeat): Promise<{ ok: true; workerId: string; lastSeenAt: string; renewed?: string[] }>;
  claim(context: WorkerContext, limit: number): Promise<{ runs: WorkClaim[]; commands: WorkerStop[] }>;
  commands(context: WorkerContext): Promise<WorkerStop[]>;
  collect(context: WorkerContext, runId: string, progress: FaultProgress): Promise<{ ok: true; status: FaultStatus; runId: string }>;
  trace(context: CallContext, runId: string): Promise<{
    taskId: string; taskKey: string; taskName: string; framework: string; fault: string; submode: string | null;
    model: string | null; runId: string; status: FaultStatus; error: string | null;
    judge: { outcome: string; faultContainmentStatus: string; reason: string } | null;
    interactions: { role: string; content: string }[];
    markers: Record<string, unknown>[];
    pipelineMarkers: Record<string, unknown>[];
    rasMarkers: Record<string, unknown>[];
    reliabilityEvents: Record<string, unknown>[];
  }>;
}

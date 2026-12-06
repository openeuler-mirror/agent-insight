import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, RequestContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import type { ArtifactStore } from '../../storage/interfaces/artifacts/store';
import type {
  FaultDeviceGateway, FaultDeviceInput, FaultFixture, FaultInjectionService, FaultItem, FaultObservedEvidence,
  FaultProgress, FaultStatus, FaultTaskDraft, FaultTaskSummary, WorkerHeartbeat, WorkClaim,
} from '../fault-injection-service';

export type FaultScenario = FaultFixture & { submodes: readonly string[] };
export type FaultRun = FaultItem & {
  status: FaultStatus;
  worker?: string;
  lease?: string;
  leaseUntil?: number;
  deviceAttempt?: number;
  deviceAckAt?: number;
  deviceInterrupted?: boolean;
  stop?: boolean;
  evidence?: Omit<FaultProgress, 'leaseToken'>;
  finalDigest?: string;
  transitions: { stage: FaultStatus; time: string }[];
};
export type FaultTask = {
  id: string;
  owner: string;
  draft: FaultTaskDraft;
  runs: Record<string, FaultRun>;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};
export type FaultWorker = WorkerHeartbeat & { id: string; lastSeenAt: string; device?: { id: string; owner: string } };
export type FaultActor = RequestContext & { projectId: string };
export interface FaultLifecycleRecords {
  insert(context: CallContext, task: FaultTask): Promise<void>;
  list(context: CallContext): Promise<FaultTask[]>;
  load(context: CallContext, taskId: string): Promise<FaultTask | undefined>;
  byRun(context: FaultActor, runId: string): Promise<FaultTask | undefined>;
  workers(context: FaultActor): Promise<FaultWorker[]>;
  heartbeat(context: FaultActor, worker: FaultWorker): Promise<void>;
  refreshDevices(context: FaultActor, workerIds: readonly string[], now: number): Promise<void>;
  update<Result>(context: FaultActor, key: { taskId: string } | { runId: string; owned?: boolean },
    update: (task: FaultTask) => Result): Promise<Result>;
  changeTasks(context: CallContext, ids: readonly string[], update: (tasks: readonly FaultTask[]) => { remove: boolean; affected: number }): Promise<number>;
  claim<Result>(context: FaultActor, workerId: string, limit: number,
    update: (worker: FaultWorker, active: number, tasks: readonly FaultTask[]) => Result): Promise<Result>;
  stops(context: FaultActor, workerId: string): Promise<{ type: 'stop'; runId: string }[]>;
  readyOwners(context: FaultActor, owners: readonly string[], now: number): Promise<readonly string[]>;
  claimDevice<Result>(context: FaultActor, workerId: string, now: number,
    update: (worker: FaultWorker, active: number, tasks: readonly FaultTask[]) => Result): Promise<Result | null>;
  expireDevices(context: FaultActor, now: number, update: (task: FaultTask) => void): Promise<void>;
  deviceStops(context: FaultActor, workerId: string, now: number): Promise<{ messageId: string; attempt: number }[]>;
}

export function faultError(code: string, category: 'not-found' | 'invalid-input' | 'conflict' | 'unavailable' | 'forbidden', message: string) {
  return new ApplicationError({ code: 'FAULT_' + code, category, safeMessage: message, retryable: category === 'unavailable' });
}
export const missingFault = () => faultError('NOT_FOUND', 'not-found', 'The reliability scenario or task does not exist.');
const conflict = (message: string) => faultError('STATE_CONFLICT', 'conflict', message);
export const taskTerminal = (status: FaultStatus) => status === 'completed' || status === 'failed' || status === 'stopped';
const time = (value: number) => new Date(value).toISOString();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const deviceLeaseInvalid = () => faultError('LEASE_INVALID', 'conflict', 'The device attempt is stale or has not been acknowledged.');
export const reliabilityDevicePlatform = 'opencode';
export const reliabilityDeviceFault = 'thinking-dead-loop';
export const reliabilityDeviceSubmode = '2';
const deviceBufferMs = 60_000;
const deviceWorkerPrefix = 'fault-device:';

function deviceWorkerId(owner: string, deviceId: string) {
  return deviceWorkerPrefix + hash(JSON.stringify([owner, deviceId]));
}

function deviceSupported(platform: string, item: FaultItem) {
  return platform === reliabilityDevicePlatform && item.fault === reliabilityDeviceFault && item.submode === reliabilityDeviceSubmode;
}

function runInput(task: FaultTask, runId: string): FaultDeviceInput {
  const { draft, runs } = task;
  const { fault, submode } = runs[runId];
  return { runId, taskKey: task.id, platform: draft.platform, agent: draft.agent, fault, submode, model: draft.model ?? null,
    prompt: draft.prompt ?? '', workspaceLogical: draft.workspace ?? 'default', timeoutSeconds: draft.timeoutSeconds ?? 120 };
}

function summarize(task: FaultTask): FaultTaskSummary {
  const { draft } = task;
  const runs = Object.values(task.runs);
  const progress = { total: runs.length, queued: 0, running: 0, completed: 0, failed: 0, judge_skipped: 0, stopped: 0 };
  for (const run of runs) {
    progress[run.status === 'collecting' ? 'running' : run.status]++;
    if (run.status === 'completed' && !run.evidence?.judge) progress.judge_skipped++;
  }
  const status = runs.every(run => taskTerminal(run.status))
    ? progress.failed > 0 ? 'failed' : progress.stopped > 0 ? 'stopped' : 'completed'
    : runs.some(run => run.status === 'running') ? 'running' : progress.running > 0 ? 'collecting' : 'queued';
  return { task_id: task.id, id: task.id, name: draft.name ?? 'Reliability test', platform: draft.platform, agent: draft.agent,
    model: draft.model ?? null, prompt: draft.prompt, items: draft.items, status, progress,
    created_at: task.createdAt, updated_at: task.updatedAt, started_at: task.startedAt, finished_at: task.finishedAt };
}

function transition(task: FaultTask, run: FaultRun, status: FaultStatus, at: number) {
  run.status = status;
  task.updatedAt = time(at);
  run.transitions.push({ stage: status, time: task.updatedAt });
  if (run.transitions.length > 128) run.transitions.shift();
  if (status === 'collecting' || status === 'running') task.startedAt ??= task.updatedAt;
  if (Object.values(task.runs).every(row => taskTerminal(row.status))) task.finishedAt = task.updatedAt;
}

function interruptExpiredDevice(task: FaultTask, run: FaultRun, now: number) {
  if (run.deviceAckAt === undefined || taskTerminal(run.status) || (run.leaseUntil ?? 0) > now) return false;
  run.deviceInterrupted = true;
  if (!run.stop) run.evidence = { ...run.evidence, failed: true };
  transition(task, run, run.stop ? 'stopped' : 'failed', now);
  return true;
}

function recordResult(task: FaultTask, id: string, input: FaultProgress, current: number, leaseMs: number) {
  const run = task.runs[id];
  const { leaseToken: _leaseToken, ...evidence } = input;
  if ((input.fault && input.fault !== run.fault) || (input.framework && input.framework !== task.draft.platform)) {
    throw conflict('The report does not match the assigned scenario.');
  }
  if (input.rasEvents?.length && (!input.sessionId || input.sessionAligned !== true || input.faultActivated !== true ||
    input.allowPartial || input.failed || input.stopped)) {
    throw faultError('RAS_EVIDENCE_INVALID', 'invalid-input', 'Reliability events require an aligned, completed fault trial.');
  }
  const digest = hash(JSON.stringify(evidence));
  if (taskTerminal(run.status)) {
    if (run.finalDigest !== digest) throw conflict('The run already has a different terminal result.');
    return { ok: true as const, status: run.status, runId: id };
  }
  if ((run.leaseUntil ?? 0) <= current) throw faultError('LEASE_INVALID', 'conflict', 'The worker lease has expired.');
  if (run.stop && !input.stopped) throw conflict('The worker must acknowledge the requested stop.');
  run.evidence = { ...run.evidence, ...Object.fromEntries(Object.entries(evidence).filter(([, value]) => value !== undefined)) };
  if (input.allowPartial && !input.stopped && !input.failed) {
    run.leaseUntil = current + leaseMs;
    if (run.status !== 'running') transition(task, run, 'running', current);
  } else {
    transition(task, run, input.stopped ? 'stopped' : input.failed ? 'failed' : 'completed', current);
    run.finalDigest = digest;
  }
  return { ok: true as const, status: run.status, runId: id };
}

export function createFaultLifecycle(options: {
  records: FaultLifecycleRecords;
  catalog: (context: CallContext, platform?: string) => Promise<readonly FaultScenario[]>;
  readSkill: (name: string) => Promise<string>;
  setup: () => Promise<string>;
  readObservedEvidence?: (context: CallContext, taskId: string) => Promise<FaultObservedEvidence>;
  now?: () => number;
  leaseMs: number;
  artifacts?: Pick<ArtifactStore, 'put'>;
}): FaultInjectionService {
  const { records, now = Date.now, leaseMs } = options;
  const onlineWorkers = async (context: FaultActor) => (await records.workers(context))
    .filter(worker => (!worker.device || worker.device.owner === context.principalId) && Date.parse(worker.lastSeenAt) > now() - 60_000);
  const actor = (context: { projectId: string; workerId: string; requestId: string }): FaultActor =>
    ({ projectId: context.projectId, principalId: 'fault-worker:' + context.workerId, requestId: context.requestId });
  const has = (inventory: WorkerHeartbeat['inventory'], platform: string) => inventory && Object.hasOwn(inventory, platform);
  function canExecute(worker: FaultWorker, task: FaultTask) {
    const { platform, agent, model } = task.draft;
    const entry = has(worker.inventory, platform) ? worker.inventory![platform] : undefined;
    return !!entry?.ready && entry.agents.some(row => row.id === agent) && (!model || entry.models.some(row => row.id === model));
  }
  const available = (worker: FaultWorker, task: FaultTask) => canExecute(worker, task) &&
    (!worker.device || task.draft.items.every(item => deviceSupported(task.draft.platform, item)));

  const expireDevices = (context: FaultActor) => {
    const current = now();
    return records.expireDevices(context, current, task => {
      for (const run of Object.values(task.runs)) interruptExpiredDevice(task, run, current);
    });
  };
  const artifacts = options.artifacts;
  const device: FaultDeviceGateway | undefined = artifacts && {
    async register(context, deviceId, { hostname, version, inventory }) {
      const platform = inventory?.[reliabilityDevicePlatform];
      await records.heartbeat(context, { hostname, version, lastSeenAt: time(now()),
        id: deviceWorkerId(context.principalId, deviceId), device: { id: deviceId, owner: context.principalId },
        inventory: platform ? { [reliabilityDevicePlatform]: platform } : {} });
    },
    refresh(context, devices) {
      return records.refreshDevices(context, [...new Set(devices.map(({ ownerId, clientId }) => deviceWorkerId(ownerId, clientId)))], now());
    },
    readyOwners(context, owners) { return records.readyOwners(context, owners, now()); },
    async claim(context, deviceId) {
      const id = deviceWorkerId(context.principalId, deviceId);
      const current = now();
      const claimed = await records.claimDevice(context, id, current, (worker, active, tasks) => {
        if (worker.device?.owner !== context.principalId || worker.device.id !== deviceId ||
          Date.parse(worker.lastSeenAt) <= current - 60_000 || active > 0) return null;
        for (const task of tasks) {
          for (const [runId, run] of Object.entries(task.runs)) {
            if (taskTerminal(run.status) || (run.leaseUntil ?? 0) > current ||
                !deviceSupported(task.draft.platform, run)) continue;
            if (interruptExpiredDevice(task, run, current)) continue;
            if (run.stop) { transition(task, run, 'stopped', current); continue; }
            if (!canExecute(worker, task)) continue;
            run.worker = id;
            run.lease = undefined;
            run.leaseUntil = current + leaseMs;
            run.deviceAttempt = (run.deviceAttempt ?? 0) + 1;
            run.evidence = undefined;
            transition(task, run, 'collecting', current);
            return { attempt: run.deviceAttempt, input: runInput(task, runId) };
          }
        }
        return null;
      });
      if (!claimed) return null;
      const bytes = Buffer.from(JSON.stringify(claimed.input));
      async function* content() { yield bytes; }
      return { ...claimed, type: 'fault.execute', version: '1', messageId: claimed.input.runId,
        correlationId: claimed.input.taskKey, payload: await artifacts.put(context, content()) };
    },
    async acknowledge(context, deviceId, messageId, { attempt, receivedDigest }) {
      const current = now();
      return records.update(context, { runId: messageId, owned: true }, task => {
        const run = task.runs[messageId];
        if (run.worker !== deviceWorkerId(context.principalId, deviceId) || run.deviceAttempt !== attempt ||
            receivedDigest !== 'sha256:' + hash(JSON.stringify(runInput(task, messageId)))) throw deviceLeaseInvalid();
        interruptExpiredDevice(task, run, current);
        if (taskTerminal(run.status)) {
          if (run.deviceAckAt === undefined) throw deviceLeaseInvalid();
          return { state: run.status === 'completed' ? 'processed' : 'failed' } as const;
        }
        if ((run.leaseUntil ?? 0) <= current) throw deviceLeaseInvalid();
        if (run.deviceAckAt === undefined) {
          run.deviceAckAt = current;
          run.leaseUntil = current + runInput(task, messageId).timeoutSeconds * 1000 + deviceBufferMs;
          transition(task, run, 'running', current);
        }
        return { state: 'received' } as const;
      });
    },
    async complete(context, deviceId, messageId, { attempt, result }) {
      if (result.allowPartial || result.leaseToken || result.stopped && result.failed || (!result.stopped && !result.failed &&
          (!result.sessionId || typeof result.sessionAligned !== 'boolean' || typeof result.faultActivated !== 'boolean'))) {
        throw faultError('INVALID_REQUEST', 'invalid-input', 'Supply a terminal device result and its session evidence.');
      }
      const current = now();
      const completed = await records.update(context, { runId: messageId, owned: true }, task => {
        const run = task.runs[messageId];
        if (run.worker !== deviceWorkerId(context.principalId, deviceId) || run.deviceAttempt !== attempt ||
            run.deviceAckAt === undefined) throw deviceLeaseInvalid();
        if (interruptExpiredDevice(task, run, current) || run.deviceInterrupted) return;
        return recordResult(task, messageId, result, current, leaseMs);
      });
      if (!completed) throw deviceLeaseInvalid();
      return completed;
    },
    stops(context, deviceId) { return records.deviceStops(context, deviceWorkerId(context.principalId, deviceId), now()); },
  };
  async function create(context: CallContext, draft: FaultTaskDraft) {
    const catalog = await options.catalog(context, draft.platform);
    const allowed = new Map(catalog.map(item => [item.id, item.submodes]));
    if (!draft.items.length || draft.items.some(item => !allowed.has(item.fault) ||
      (item.submode !== null && !allowed.get(item.fault)?.includes(item.submode)))) {
      throw faultError('SCENARIO_INVALID', 'invalid-input', 'Choose a supported reliability scenario and submode.');
    }
    const createdAt = time(now());
    const id = randomUUID();
    const task: FaultTask = {
      id, owner: context.principalId, draft, createdAt, updatedAt: createdAt, startedAt: null, finishedAt: null,
      runs: Object.fromEntries(draft.items.map(item => [randomUUID(), { ...item, status: 'queued', transitions: [{ stage: 'queued', time: createdAt }] }])),
    };
    const online = await onlineWorkers(context);
    if (online.some(worker => has(worker.inventory, draft.platform) &&
      (!worker.device || draft.items.every(item => deviceSupported(draft.platform, item)))) &&
      !online.some(worker => available(worker, task))) {
      throw faultError('AGENT_UNAVAILABLE', 'invalid-input', 'The selected Agent or model is unavailable for this platform.');
    }
    await records.insert(context, task);
    return { task: summarize(task), async: true as const, needsWorker: !online.some(worker => available(worker, task)) };
  }
  async function taskFor(context: CallContext, id: string) {
    await expireDevices(context);
    const task = await records.load(context, id);
    if (!task) throw missingFault();
    return task;
  }
  return {
    device,
    setupInstructions: options.setup,
    async catalog(context, platform) { return [...await options.catalog(context, platform)]; },
    async readSkill(context, name) {
      const match = (await options.catalog(context)).find(item => item.id === name || item.skillName === name);
      if (!match) throw missingFault();
      return { name: match.id, skillName: match.skillName, filename: 'SKILL.md', content: await options.readSkill(match.skillName) };
    },
    async health(context) {
      const [workers, catalog] = await Promise.all([onlineWorkers(context), options.catalog(context)]);
      const platforms = [...new Set(catalog.flatMap(item => item.platforms))].sort();
      return { ok: true, needsWorker: !workers.some(worker => Object.values(worker.inventory ?? {}).some(item => item.ready)),
        workers: workers.map(worker => ({ workerId: worker.device?.id ?? worker.id, hostname: worker.hostname ?? null, version: worker.version ?? null,
          lastSeenAt: worker.lastSeenAt })),
        platforms: platforms.map(id => {
          const ready = workers.some(worker => has(worker.inventory, id) && worker.inventory![id].ready);
          return { id, label: id, readiness: ready ? 'ready' : 'not_ready', executable: null,
            preflight_errors: ready ? [] : ['FAULT_WORKER_NOT_READY'] };
        }) };
    },
    async inventory(context, platform) {
      const worker = (await onlineWorkers(context)).find(row => has(row.inventory, platform) && row.inventory![platform].ready);
      if (!worker) throw faultError('WORKER_NOT_READY', 'unavailable', 'No online worker is ready for this platform.');
      return { platform, source: 'worker', workerId: worker.device?.id ?? worker.id, lastSeenAt: worker.lastSeenAt,
        agents: worker.inventory![platform].agents, models: worker.inventory![platform].models };
    },
    createTask: create,
    async listTasks(context, status) {
      await expireDevices(context);
      const tasks = (await records.list(context)).map(summarize);
      return status ? tasks.filter(task => task.status === status) : tasks;
    },
    async getTask(context, id) {
      const task = await taskFor(context, id);
      return { ...summarize(task), runs: Object.entries(task.runs).map(([id, run]) => ({
        run_id: id, fault: run.fault, submode: run.submode, status: run.status,
        outcome: run.evidence?.judge?.outcome, error: run.deviceInterrupted && run.status === 'failed' ? 'FAULT_DEVICE_INTERRUPTED'
          : run.evidence?.failed ? 'FAULT_WORKER_RUN_FAILED' : undefined,
      })) };
    },
    async rerunTask(context, id, timeoutSeconds) {
      const original = await taskFor(context, id);
      if (!taskTerminal(summarize(original).status)) throw conflict('Finish or stop this trial before rerunning it.');
      return create(context, { ...original.draft, timeoutSeconds: timeoutSeconds ?? original.draft.timeoutSeconds });
    },
    stopTasks(context, ids) {
      return records.changeTasks(context, ids, tasks => {
        let affected = 0;
        const current = now();
        for (const task of tasks) {
          const eligible = Object.values(task.runs).filter(run => !taskTerminal(run.status) && !run.stop);
          if (!eligible.length) continue;
          affected++;
          for (const run of eligible) {
            run.stop = true;
            if (run.status === 'queued' || (run.leaseUntil ?? 0) <= current ||
                run.worker?.startsWith(deviceWorkerPrefix) && run.deviceAckAt === undefined) {
              transition(task, run, 'stopped', current);
            }
          }
          task.updatedAt = time(current);
        }
        return { remove: false, affected };
      });
    },
    deleteTasks(context, ids) {
      return records.changeTasks(context, ids, tasks => {
        if (tasks.some(task => !taskTerminal(summarize(task).status))) throw conflict('Stop active trials before deletion.');
        return { remove: true, affected: tasks.length };
      });
    },
    async heartbeat(context, input) {
      const worker = { ...input, id: context.workerId, lastSeenAt: time(now()) };
      await records.heartbeat(actor(context), worker);
      const renewed: string[] = [];
      for (const ref of input.active ?? []) {
        try {
          const accepted = await records.update(actor(context), { runId: ref.runId }, task => {
            const run = task.runs[ref.runId];
            const current = now();
            if (run.worker !== context.workerId || run.lease !== ref.leaseToken || taskTerminal(run.status) ||
              (run.leaseUntil ?? 0) <= current) return false;
            run.leaseUntil = current + leaseMs;
            if (run.status === 'collecting') transition(task, run, 'running', current);
            return true;
          });
          if (accepted) renewed.push(ref.runId);
        } catch (error) {
          if (!(error instanceof ApplicationError) || error.definition.code !== 'FAULT_NOT_FOUND') throw error;
        }
      }
      return { ok: true, workerId: context.workerId, lastSeenAt: worker.lastSeenAt, renewed };
    },
    async claim(context, limit) {
      const user = actor(context);
      const runs = await records.claim(user, context.workerId, limit, (worker, active, tasks) => {
        if (Date.parse(worker.lastSeenAt) <= now() - 60_000) {
          throw faultError('WORKER_NOT_READY', 'unavailable', 'Send a worker heartbeat before claiming a run.');
        }
        const claims: WorkClaim[] = [];
        const available = Math.min(limit, Math.max(0, 16 - active));
        for (const task of tasks) {
          const current = now();
          for (const [runId, run] of Object.entries(task.runs)) {
            if (taskTerminal(run.status) || (run.leaseUntil ?? 0) > current) continue;
            if (interruptExpiredDevice(task, run, current)) continue;
            if (run.stop) { transition(task, run, 'stopped', current); continue; }
            if (claims.length >= available || !canExecute(worker, task)) continue;
            run.worker = worker.id;
            run.lease = randomUUID();
            run.leaseUntil = current + leaseMs;
            run.evidence = undefined;
            transition(task, run, 'collecting', current);
            const { draft } = task;
            claims.push({ runId, taskKey: task.id, platform: draft.platform, agent: draft.agent, fault: run.fault,
              submode: run.submode, model: draft.model ?? null, prompt: draft.prompt ?? '', workspaceLogical: draft.workspace ?? 'default',
              timeoutSeconds: draft.timeoutSeconds ?? 120, stopRequested: false, leaseToken: run.lease, leaseMs });
          }
        }
        return claims;
      });
      return { runs, commands: await records.stops(user, context.workerId) };
    },
    commands(context) { return records.stops(actor(context), context.workerId); },
    collect(context, id, input) {
      return records.update(actor(context), { runId: id }, task => {
        const run = task.runs[id];
        if (run.worker !== context.workerId || !input.leaseToken || run.lease !== input.leaseToken) {
          throw faultError('LEASE_INVALID', 'conflict', 'This run is no longer assigned to that worker lease.');
        }
        return recordResult(task, id, input, now(), leaseMs);
      });
    },
    async trace(context, id) {
      await expireDevices(context);
      const task = await records.byRun(context, id);
      if (!task || task.owner !== context.principalId) throw missingFault();
      const run = task.runs[id];
      const evidence = run.evidence;
      const observed = evidence?.sessionId && evidence.sessionAligned !== false
        ? await options.readObservedEvidence?.(context, evidence.sessionId) : undefined;
      return { taskId: evidence?.sessionId ?? '', taskKey: task.id, taskName: summarize(task).name, framework: task.draft.platform,
        fault: run.fault, submode: run.submode, model: task.draft.model ?? observed?.model ?? null, runId: id, status: run.status,
        error: run.deviceInterrupted && run.status === 'failed' ? 'FAULT_DEVICE_INTERRUPTED' : evidence?.failed ? 'FAULT_WORKER_RUN_FAILED' : null,
        judge: evidence?.judge ?? null,
        interactions: observed?.interactions.length ? observed.interactions : [...evidence?.interactions ?? []], markers: [...evidence?.markers ?? []],
        pipelineMarkers: run.transitions, rasMarkers: observed?.rasMarkers ?? [], reliabilityEvents: [] };
    },
  };
}

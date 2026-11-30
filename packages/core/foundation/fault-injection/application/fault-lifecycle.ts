import { createHash, randomUUID } from 'node:crypto';
import type { CallContext, RequestContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import type {
  FaultFixture, FaultInjectionService, FaultItem, FaultObservedEvidence, FaultProgress, FaultStatus, FaultTaskDraft, FaultTaskSummary, WorkerHeartbeat, WorkClaim,
} from '../fault-injection-service';

export type FaultScenario = FaultFixture & { submodes: readonly string[] };
export type FaultRun = FaultItem & {
  status: FaultStatus;
  worker?: string;
  lease?: string;
  leaseUntil?: number;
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
export type FaultWorker = WorkerHeartbeat & { id: string; lastSeenAt: string };
export type FaultActor = RequestContext & { projectId: string };
export interface FaultLifecycleRecords {
  insert(context: CallContext, task: FaultTask): Promise<void>;
  list(context: CallContext): Promise<FaultTask[]>;
  load(context: CallContext, taskId: string): Promise<FaultTask | undefined>;
  byRun(context: FaultActor, runId: string): Promise<FaultTask | undefined>;
  workers(context: FaultActor): Promise<FaultWorker[]>;
  heartbeat(context: FaultActor, worker: FaultWorker): Promise<void>;
  update<Result>(context: FaultActor, key: { taskId: string } | { runId: string }, update: (task: FaultTask) => Result): Promise<Result>;
  changeTasks(context: CallContext, ids: readonly string[], update: (tasks: readonly FaultTask[]) => { remove: boolean; affected: number }): Promise<number>;
  claim<Result>(context: FaultActor, workerId: string, limit: number,
    update: (worker: FaultWorker, active: number, tasks: readonly FaultTask[]) => Result): Promise<Result>;
  stops(context: FaultActor, workerId: string): Promise<{ type: 'stop'; runId: string }[]>;
}

export function faultError(code: string, category: 'not-found' | 'invalid-input' | 'conflict' | 'unavailable' | 'forbidden', message: string) {
  return new ApplicationError({ code: 'FAULT_' + code, category, safeMessage: message, retryable: category === 'unavailable' });
}
export const missingFault = () => faultError('NOT_FOUND', 'not-found', 'The reliability scenario or task does not exist.');
const conflict = (message: string) => faultError('STATE_CONFLICT', 'conflict', message);
export const taskTerminal = (status: FaultStatus) => status === 'completed' || status === 'failed' || status === 'stopped';
const time = (value: number) => new Date(value).toISOString();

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

export function createFaultLifecycle(options: {
  records: FaultLifecycleRecords;
  catalog: (context: CallContext, platform?: string) => Promise<readonly FaultScenario[]>;
  readSkill: (name: string) => Promise<string>;
  setup: () => Promise<string>;
  readObservedEvidence?: (context: CallContext, taskId: string) => Promise<FaultObservedEvidence>;
  now?: () => number;
  leaseMs: number;
}): FaultInjectionService {
  const { records, now = Date.now, leaseMs } = options;
  const onlineWorkers = async (context: FaultActor) => (await records.workers(context))
    .filter(worker => Date.parse(worker.lastSeenAt) > now() - 60_000);
  const actor = (context: { projectId: string; workerId: string; requestId: string }): FaultActor =>
    ({ projectId: context.projectId, principalId: 'fault-worker:' + context.workerId, requestId: context.requestId });
  const has = (inventory: WorkerHeartbeat['inventory'], platform: string) => inventory && Object.hasOwn(inventory, platform);
  function canExecute(worker: FaultWorker, task: FaultTask) {
    const { platform, agent, model } = task.draft;
    const entry = has(worker.inventory, platform) ? worker.inventory![platform] : undefined;
    return !!entry?.ready && entry.agents.some(row => row.id === agent) && (!model || entry.models.some(row => row.id === model));
  }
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
    if (online.some(worker => has(worker.inventory, draft.platform)) && !online.some(worker => canExecute(worker, task))) {
      throw faultError('AGENT_UNAVAILABLE', 'invalid-input', 'The selected Agent or model is unavailable for this platform.');
    }
    await records.insert(context, task);
    return { task: summarize(task), async: true as const, needsWorker: !online.some(worker => canExecute(worker, task)) };
  }
  async function taskFor(context: CallContext, id: string) {
    const task = await records.load(context, id);
    if (!task) throw missingFault();
    return task;
  }
  return {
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
        workers: workers.map(worker => ({ workerId: worker.id, hostname: worker.hostname ?? null, version: worker.version ?? null,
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
      return { platform, source: 'worker', workerId: worker.id, lastSeenAt: worker.lastSeenAt,
        agents: worker.inventory![platform].agents, models: worker.inventory![platform].models };
    },
    createTask: create,
    async listTasks(context, status) {
      const tasks = (await records.list(context)).map(summarize);
      return status ? tasks.filter(task => task.status === status) : tasks;
    },
    async getTask(context, id) {
      const task = await taskFor(context, id);
      return { ...summarize(task), runs: Object.entries(task.runs).map(([id, run]) => ({
        run_id: id, fault: run.fault, submode: run.submode, status: run.status,
        outcome: run.evidence?.judge?.outcome, error: run.evidence?.failed ? 'FAULT_WORKER_RUN_FAILED' : undefined,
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
        for (const task of tasks) {
          const eligible = Object.values(task.runs).filter(run => !taskTerminal(run.status) && !run.stop);
          if (!eligible.length) continue;
          affected++;
          for (const run of eligible) {
            run.stop = true;
            if (run.status === 'queued' || (run.leaseUntil ?? 0) <= now()) transition(task, run, 'stopped', now());
          }
          task.updatedAt = time(now());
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
      const { leaseToken, ...evidence } = input;
      return records.update(actor(context), { runId: id }, task => {
        const run = task.runs[id];
        if (run.worker !== context.workerId || !leaseToken || run.lease !== leaseToken) {
          throw faultError('LEASE_INVALID', 'conflict', 'This run is no longer assigned to that worker lease.');
        }
        if ((input.fault && input.fault !== run.fault) || (input.framework && input.framework !== task.draft.platform)) {
          throw conflict('The report does not match the assigned scenario.');
        }
        const digest = createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
        if (taskTerminal(run.status)) {
          if (run.finalDigest !== digest) throw conflict('The run already has a different terminal result.');
          return { ok: true, status: run.status, runId: id };
        }
        const current = now();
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
        return { ok: true, status: run.status, runId: id };
      });
    },
    async trace(context, id) {
      const task = await records.byRun(context, id);
      if (!task || task.owner !== context.principalId) throw missingFault();
      const run = task.runs[id];
      const evidence = run.evidence;
      const observed = evidence?.sessionId && evidence.sessionAligned !== false
        ? await options.readObservedEvidence?.(context, evidence.sessionId) : undefined;
      return { taskId: evidence?.sessionId ?? '', taskKey: task.id, taskName: summarize(task).name, framework: task.draft.platform,
        fault: run.fault, submode: run.submode, model: task.draft.model ?? observed?.model ?? null, runId: id, status: run.status,
        error: evidence?.failed ? 'FAULT_WORKER_RUN_FAILED' : null, judge: evidence?.judge ?? null,
        interactions: observed?.interactions.length ? observed.interactions : [...evidence?.interactions ?? []], markers: [...evidence?.markers ?? []],
        pipelineMarkers: run.transitions, rasMarkers: observed?.rasMarkers ?? [], reliabilityEvents: [] };
    },
  };
}

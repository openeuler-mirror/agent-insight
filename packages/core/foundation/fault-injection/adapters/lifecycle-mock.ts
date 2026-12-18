import { randomUUID } from 'node:crypto';
import type { CallContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import type { FaultFixture, FaultInjectionService, FaultProgress, WorkerHeartbeat, FaultStatus, FaultTaskDraft, FaultTaskSummary, WorkClaim, WorkerContext, WorkerStop } from '../fault-injection-service';

const platformId = 'mock';
const agentId = 'mock-reliability-agent';
const modelId = 'mock-model';
const maxTasks = 128;
const fixture: FaultFixture = {
  id: 'mock-status-notification', name: 'mock-status-notification', skillName: 'mock-status-notification',
  labelEn: 'Simulated status notification', labelZh: '模拟状态提醒', description: 'Synthetic workflow states for UI and API verification.',
  platforms: [platformId],
};

interface Run {
  id: string; task: Task; fault: string; status: FaultStatus; workerId?: string; stop: boolean;
  marks: { stage: FaultStatus; time: string; synthetic: true }[];
  finalInput?: string;
}
interface Task {
  id: string; owner: string; draft: FaultTaskDraft; createdAt: string; updatedAt: string; startedAt: string | null;
  finishedAt: string | null; runs: Run[];
}
interface Worker {
  id: string; seen: number; hostname: string | null; version: string | null;
}
interface State {
  tasks: Map<string, Task>;
  runs: Map<string, Run>;
  worker?: Worker;
}

function error(code: string, category: 'conflict' | 'not-found' | 'invalid-input' | 'capacity' | 'forbidden', safeMessage: string) {
  return new ApplicationError({ code: 'FAULT_MOCK_' + code, category, safeMessage, retryable: category === 'capacity' });
}
const missing = () => error('NOT_FOUND', 'not-found', 'The reliability fixture or task was not found.');
const conflict = (message: string) => error('STATE_CONFLICT', 'conflict', message);
const terminal = (status: FaultStatus) => status === 'completed' || status === 'failed' || status === 'stopped';
const nowIso = (time: number) => new Date(time).toISOString();

function taskStatus(task: Task): FaultStatus {
  const statuses = task.runs.map(run => run.status);
  if (statuses.every(terminal)) {
    if (statuses.includes('failed')) return 'failed';
    if (statuses.includes('stopped')) return 'stopped';
    return 'completed';
  }
  if (statuses.includes('collecting')) return 'collecting';
  if (statuses.includes('running')) return 'running';
  return 'queued';
}

function viewTask(task: Task): FaultTaskSummary {
  const { draft } = task;
  const counts = { total: task.runs.length, queued: 0, running: 0, completed: 0, failed: 0, judge_skipped: 0, stopped: 0 };
  for (const run of task.runs) counts[run.status === 'collecting' ? 'running' : run.status]++;
  return { task_id: task.id, id: task.id, name: draft.name ?? 'Mock reliability task', status: taskStatus(task),
    platform: draft.platform, agent: draft.agent, model: draft.model ?? null, prompt: draft.prompt, items: structuredClone(draft.items),
    progress: counts, created_at: task.createdAt, updated_at: task.updatedAt, started_at: task.startedAt, finished_at: task.finishedAt };
}

interface FaultFixtureService extends FaultInjectionService {
  heartbeat(context: WorkerContext, input: WorkerHeartbeat): Promise<{ ok: true; workerId: string; lastSeenAt: string; renewed?: string[] }>;
  commands(context: WorkerContext): Promise<WorkerStop[]>;
  collect(context: WorkerContext, runId: string, progress: FaultProgress): Promise<{ ok: true; status: FaultStatus; runId: string }>;
  claim(context: WorkerContext, limit: number): Promise<{ runs: WorkClaim[]; commands: WorkerStop[] }>;
}

export function createFaultInjectionMock({ now = Date.now }: { now?: () => number } = {}): FaultFixtureService {
  const projects = new Map<string, State>();

  function project(projectId: string) {
    let state = projects.get(projectId);
    if (!state) {
      if (projects.size >= 64) throw error('CAPACITY', 'capacity', 'The reliability Mock is full.');
      state = { tasks: new Map(), runs: new Map() };
      projects.set(projectId, state);
    }
    return state;
  }

  function worker(state: State) {
    return state.worker && now() - state.worker.seen <= 60_000 ? state.worker : undefined;
  }

  function authorizedWorker(context: WorkerContext, state: State) {
    const active = worker(state);
    if (!active || active.id !== context.workerId) throw conflict('Record a fixture worker heartbeat before claiming work.');
    return active;
  }

  function writableTask(context: CallContext, taskId: string) {
    const task = project(context.projectId).tasks.get(taskId);
    if (!task || task.owner !== context.principalId) throw missing();
    return task;
  }

  function transition(run: Run, status: FaultStatus) {
    const time = nowIso(now());
    run.status = status;
    run.marks.push({ stage: status, time, synthetic: true });
    const task = run.task;
    task.updatedAt = time;
    if (status === 'running') task.startedAt ??= time;
    if (task.runs.every(row => terminal(row.status))) task.finishedAt ??= time;
  }

  function newTask(context: CallContext, draft: FaultTaskDraft) {
    const state = project(context.projectId);
    if (state.tasks.size >= maxTasks) throw error('CAPACITY', 'capacity', 'The reliability fixture task limit has been reached.');
    if (draft.platform !== platformId || draft.agent !== agentId || (draft.model && draft.model !== modelId) ||
        !draft.items.length || draft.items.length > 20 || draft.items.some(item => item.fault !== fixture.id || item.submode !== null)) {
      throw error('INVALID_FIXTURE', 'invalid-input', 'Choose an available synthetic reliability fixture.');
    }
    const time = nowIso(now());
    const task: Task = { id: 'mock-fault-task-' + randomUUID(), owner: context.principalId, draft: structuredClone(draft),
      createdAt: time, updatedAt: time, startedAt: null, finishedAt: null, runs: [] };
    for (const item of draft.items) {
      const run: Run = { id: 'mock-fault-run-' + randomUUID(), task, fault: item.fault, status: 'queued', stop: false,
        marks: [{ stage: 'queued', time, synthetic: true }] };
      state.runs.set(run.id, run);
      task.runs.push(run);
    }
    state.tasks.set(task.id, task);
    return { task: viewTask(task), async: true as const, needsWorker: !worker(state) };
  }

  function stopCommands(state: State, workerId: string) {
    return [...state.runs.values()].filter(run => run.workerId === workerId && run.stop && !terminal(run.status))
      .map(run => ({ type: 'stop' as const, runId: run.id }));
  }

  return {
    async setupInstructions() {
      return "#!/bin/sh\nprintf '%s\\n' 'Agent Insight reliability fixture. No worker will be installed.'\n";
    },
    async catalog(_context, platform) {
      return platform && platform !== platformId ? [] : [structuredClone(fixture)];
    },
    async readSkill(_context, name) {
      if (name !== fixture.id) throw missing();
      return { name, skillName: fixture.skillName, filename: 'SKILL.md',
        content: '# Simulated status notification\n\nA synthetic fixture for validating the task UI. It replays status metadata in memory.\n' };
    },
    async health(context) {
      const active = worker(project(context.projectId));
      return { ok: true, needsWorker: !active, workers: active ? [{
        workerId: active.id, hostname: active.hostname, version: active.version, lastSeenAt: nowIso(active.seen),
      }] : [], platforms: [{ id: platformId, label: 'Mock reliability', executable: null, readiness: active ? 'ready' : 'not_ready',
        preflight_errors: active ? [] : ['FAULT_MOCK_WORKER_OFFLINE'] }] };
    },
    async inventory(context, platform) {
      if (platform !== platformId) throw missing();
      const active = worker(project(context.projectId));
      if (!active) throw conflict('The fixture worker is offline.');
      return { platform, source: 'worker', workerId: active.id, lastSeenAt: nowIso(active.seen),
        agents: [{ id: agentId, label: 'Mock reliability agent' }], models: [{ id: modelId, label: 'Mock model' }] };
    },
    async createTask(context, draft) {
      return newTask(context, draft);
    },
    async listTasks(context, status) {
      return [...project(context.projectId).tasks.values()].filter(task => task.owner === context.principalId &&
        (!status || taskStatus(task) === status)).map(viewTask).reverse();
    },
    async getTask(context, id) {
      const task = writableTask(context, id);
      return { ...viewTask(task), runs: task.runs.map(run => ({ run_id: run.id, fault: run.fault, submode: null,
        status: run.status, ...(run.status === 'completed' && { outcome: 'pass' }),
        ...(run.status === 'failed' && { outcome: 'fail', error: 'FAULT_MOCK_REPORTED_FAILURE' }) })) };
    },
    async rerunTask(context, id, timeoutSeconds) {
      const original = writableTask(context, id);
      if (!terminal(taskStatus(original))) throw conflict('Stop or finish this fixture task before rerunning it.');
      const { task, needsWorker } = newTask(context, { ...original.draft, timeoutSeconds: timeoutSeconds ?? original.draft.timeoutSeconds });
      return { task, needsWorker };
    },
    async stopTasks(context, ids) {
      const state = project(context.projectId);
      const selected = [...new Set(ids)].map(id => writableTask(context, id));
      let count = 0;
      const online = worker(state) !== undefined;
      for (const task of selected) {
        const unfinished = task.runs.filter(run => !terminal(run.status) && (!run.stop || !online));
        if (!unfinished.length) continue;
        count++;
        for (const run of unfinished) {
          run.stop = true;
          if (run.status === 'queued' || !online) transition(run, 'stopped');
        }
      }
      return count;
    },
    async deleteTasks(context, ids) {
      const state = project(context.projectId);
      const selected = [...new Set(ids)].map(id => writableTask(context, id));
      if (selected.some(task => !terminal(taskStatus(task)))) throw conflict('Stop or finish fixture tasks before deleting them.');
      for (const task of selected) {
        state.tasks.delete(task.id);
        for (const run of task.runs) state.runs.delete(run.id);
      }
      return selected.length;
    },
    async heartbeat(context, input) {
      const state = project(context.projectId);
      if (state.worker && state.worker.id !== context.workerId) throw error('WORKER_FORBIDDEN', 'forbidden', 'The fixture worker does not match the configured identity.');
      const time = now();
      state.worker = { id: context.workerId, seen: time, hostname: input.hostname ?? null, version: input.version ?? null };
      return { ok: true, workerId: context.workerId, lastSeenAt: nowIso(time) };
    },
    async claim(context, limit) {
      const state = project(context.projectId);
      authorizedWorker(context, state);
      const assigned = [...state.runs.values()].filter(run => run.workerId === context.workerId && !terminal(run.status)).length;
      const capacity = Math.max(0, 16 - assigned);
      const selected = [...state.runs.values()].filter(run => run.status === 'queued').slice(0, Math.min(limit, capacity));
      const runs = selected.map(run => {
        const { task } = run;
        run.workerId = context.workerId;
        transition(run, 'running');
        return { runId: run.id, taskKey: task.id, platform: platformId, agent: agentId, fault: fixture.id,
          submode: null, prompt: 'fixture-only', model: task.draft.model ?? null, workspaceLogical: 'fixture-only',
          timeoutSeconds: task.draft.timeoutSeconds ?? null, stopRequested: run.stop };
      });
      return { runs, commands: stopCommands(state, context.workerId) };
    },
    async commands(context) {
      const state = project(context.projectId);
      authorizedWorker(context, state);
      return stopCommands(state, context.workerId);
    },
    async collect(context, runId, progress) {
      const run = project(context.projectId).runs.get(runId);
      if (!run || run.workerId !== context.workerId) throw missing();
      if ((progress.taskId && progress.taskId !== run.task.id) || (progress.fault && progress.fault !== run.fault) ||
          (progress.framework && progress.framework !== platformId)) throw conflict('The report does not match the assigned fixture run.');
      const stamp = JSON.stringify(progress);
      if (terminal(run.status)) {
        if (stamp === run.finalInput) return { ok: true, status: run.status, runId };
        throw conflict('The fixture run already has a terminal result.');
      }
      if (progress.allowPartial && !progress.stopped && !progress.failed) {
        if (run.stop) throw conflict('The run is waiting for a stop acknowledgement.');
        if (run.status !== 'collecting') transition(run, 'collecting');
      } else {
        if (run.stop && !progress.stopped) throw conflict('A stop acknowledgement is required.');
        transition(run, progress.stopped ? 'stopped' : progress.failed ? 'failed' : 'completed');
        run.finalInput = stamp;
      }
      return { ok: true, status: run.status, runId };
    },
    async trace(context, id) {
      const row = project(context.projectId).runs.get(id);
      if (!row || row.task.owner !== context.principalId) throw missing();
      const task = viewTask(row.task);
      const markers = structuredClone(row.marks);
      return { taskId: task.id, taskKey: task.id, taskName: task.name, framework: platformId, fault: row.fault,
        submode: null, model: task.model, runId: row.id, status: row.status, error: row.status === 'failed' ? 'FAULT_MOCK_REPORTED_FAILURE' : null,
        judge: row.status === 'completed' ? { outcome: 'pass', faultContainmentStatus: 'contained', reason: 'Synthetic fixture run completed.' } : null,
        interactions: row.status === 'completed' ? [{ role: 'system', content: 'Offline fixture recorded completion.' }] : [],
        markers, pipelineMarkers: structuredClone(markers), rasMarkers: [], reliabilityEvents: terminal(row.status) ? [{
          name: fixture.id, status: row.status, synthetic: true,
        }] : [] };
    },
  };
}

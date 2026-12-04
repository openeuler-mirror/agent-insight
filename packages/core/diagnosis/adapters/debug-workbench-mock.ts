import { randomUUID } from 'node:crypto';
import type { CallContext } from '../../foundation/common/context/call-context';
import { caseDiagnosisError } from './case-diagnosis-mock';
import type { DebugDraft, DebugHistoryEntry, DebugOutput, DebugWorkbenchService } from '../interfaces/debug-workbench-service';

interface StoredJob {
  started: number;
  input: DebugDraft;
  result: DebugOutput;
}
interface Store {
  jobs: Map<string, StoredJob>;
  history: Map<string, DebugHistoryEntry>;
  replay: Map<string, { digest: string; id: string }>;
}
const missing = () => caseDiagnosisError('DEBUG_WORKBENCH_NOT_FOUND', 'not-found', 'Debug workbench record not found.');
const conflict = () => caseDiagnosisError('DEBUG_WORKBENCH_CONFLICT', 'conflict', 'The debug result is unavailable or the retry parameters have changed.');

export function createDebugWorkbenchMock(options: {
  now?: () => number;
  readSkill?: (context: CallContext, name: string, version: number) => Promise<{ content: string }>;
} = {}): DebugWorkbenchService {
  const now = options.now ?? Date.now;
  const scopes = new Map<string, Store>();
  function scope(context: CallContext) {
    const key = JSON.stringify([context.projectId, context.principalId]);
    let state = scopes.get(key);
    if (!state) {
      state = { jobs: new Map(), history: new Map(), replay: new Map() };
      scopes.set(key, state);
    }
    return state;
  }
  function existing(state: Store, key: string, payload: unknown) {
    const request = state.replay.get(key);
    if (request && request.digest !== JSON.stringify(payload)) throw conflict();
    return request?.id;
  }
  function lookup(state: Store, id: string) {
    const job = state.jobs.get(id);
    if (!job) throw missing();
    return job;
  }
  return {
    async start(context, input, key) {
      if (input.skillName && input.skillVersion && options.readSkill) await options.readSkill(context, input.skillName, input.skillVersion);
      const state = scope(context);
      const requestKey = 'execute:' + key;
      const id = existing(state, requestKey, input);
      if (id) return { jobId: id };
      const jobId = 'debug-mock-' + randomUUID();
      const output = 'Mock ' + input.mode + (input.skillName ? ' (' + input.skillName + ' v' + (input.skillVersion ?? 1) + ')' : '') + ': ' + input.query;
      state.jobs.set(jobId, { input, started: now(), result: {
        output, timeCost: '0.8 s', tokenUsage: Math.ceil(output.length / 4), sessionId: 'debug-mock-session-' + randomUUID(),
      } });
      state.replay.set(requestKey, { digest: JSON.stringify(input), id: jobId });
      return { jobId };
    },
    async job(context, id) {
      const job = lookup(scope(context), id);
      const elapsed = now() - job.started;
      if (elapsed < 200) return { status: 'queued' };
      if (elapsed < 800) return { status: 'running' };
      return { status: 'completed', ...job.result };
    },
    async history(context, { skillName, cursor }) {
      const list = [...scope(context).history.values()].reverse().filter(item => !skillName || item.skillName === skillName);
      const index = cursor ? list.findIndex(item => item.id === cursor) : -1;
      if (cursor && index < 0) throw missing();
      const items = list.slice(index + 1, index + 21);
      return { items: structuredClone(items), nextCursor: list.length > index + 21 ? items.at(-1)?.id : undefined };
    },
    async saveHistory(context, input, key) {
      const state = scope(context);
      const requestKey = 'history:' + key;
      const id = existing(state, requestKey, input);
      if (id) {
        const record = state.history.get(id);
        if (!record) throw missing();
        return structuredClone(record);
      }
      const results = input.results.map(({ jobId, side }) => {
        const job = lookup(state, jobId);
        if (now() - job.started < 800 || job.input.query !== input.query) throw conflict();
        return { ...job.result, jobId, side };
      });
      const row = { ...input, id: randomUUID(), createdAt: new Date(now()).toISOString(), results };
      state.history.set(row.id, row);
      state.replay.set(requestKey, { digest: JSON.stringify(input), id: row.id });
      return structuredClone(row);
    },
    async deleteHistory(context, id) {
      if (!scope(context).history.delete(id)) throw missing();
    },
    async reviewSkill(context, name, version) {
      if (!options.readSkill) throw missing();
      const data = await options.readSkill(context, name, version);
      const lines = data.content.split('\n').filter(line => line.trim()).length;
      return { diagnosis: { mode: 'fallback', problem: 'Reviewed version ' + version + ' with ' + lines + ' non-empty lines.',
        suggestion: 'Check inputs, expected outputs, and a failure example before comparing skill versions.' } };
    },
  };
}

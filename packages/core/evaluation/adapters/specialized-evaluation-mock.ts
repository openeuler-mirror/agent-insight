import { randomUUID } from 'node:crypto';
import type { CallContext } from '../../foundation/common/context/call-context';
import { evaluationOperationKey, invalidEvaluationRequest, requestError } from '../validation/evaluation-request-input';
import type {
  SpecializedEvaluationService, StaticEvaluationRecord, TriggerCaseDraft, TriggerEvaluationRun, TriggerSet,
} from '../interfaces/specialized-evaluation-service';

interface StoredSet {
  readonly set: TriggerSet;
  readonly readyAt?: number;
}
interface StoredRun {
  readonly result: TriggerEvaluationRun;
  readonly readyAt: number;
  cancelled: boolean;
}

interface Owner {
  readonly statics: Map<string, StaticEvaluationRecord[]>;
  readonly sets: Map<string, StoredSet[]>;
  readonly runs: Map<string, StoredRun[]>;
  readonly operations: Map<string, { fingerprint: string; result: unknown }>;
}

const missing = () => requestError('SKILL_EVALUATION_NOT_FOUND', 'not-found', '未找到该 Skill 的评测资源。');
const conflict = () => requestError('SKILL_EVALUATION_CONFLICT', 'conflict', '评测资源已经更新或正在运行。');

export function createSpecializedEvaluationMock({
  readSkill, now = Date.now,
}: {
  readSkill: (context: CallContext, name: string, version?: number) => Promise<{ readonly content: string }>;
  now?: () => number;
}): SpecializedEvaluationService {
  const owners = new Map<string, Owner>();
  function owner(context: CallContext) {
    const scope = JSON.stringify([context.projectId, context.principalId]);
    let state = owners.get(scope);
    if (!state) {
      state = { statics: new Map(), sets: new Map(), runs: new Map(), operations: new Map() };
      owners.set(scope, state);
    }
    return state;
  }

  const time = () => new Date(now()).toISOString();
  function once<T>(context: CallContext, scope: string, key: string, input: unknown, commit: () => T) {
    evaluationOperationKey(key);
    const { operations } = owner(context);
    const id = JSON.stringify([scope, key]);
    const fingerprint = JSON.stringify(input);
    const previous = operations.get(id);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw conflict();
      return structuredClone(previous.result as T);
    }
    const result = commit();
    operations.set(id, { fingerprint, result: structuredClone(result) });
    return result;
  }

  function setView(value: StoredSet): TriggerSet {
    if (value.set.status === 'drafting' && value.readyAt !== undefined && value.readyAt <= now()) return { ...value.set, status: 'ready' };
    return value.set;
  }

  function runView(run: StoredRun): TriggerEvaluationRun {
    if (!run.cancelled && now() >= run.readyAt) return run.result;
    return { ...run.result, status: run.cancelled ? 'cancelled' : 'running',
      results: [], passRate: null, truePositiveRate: null, falsePositiveRate: null };
  }

  function storeSet(context: CallContext, name: string, parts: {
    readonly items: readonly TriggerCaseDraft[];
    readonly description?: string;
    readonly versionSource: TriggerSet['versionSource'];
    readonly note?: string;
    readonly versionId?: string;
  }) {
    const group = owner(context).sets.get(name) ?? [];
    const latest = group.at(-1);
    if (parts.versionId !== undefined && (!latest || setView(latest).status !== 'ready' || latest.set.id !== parts.versionId)) {
      throw conflict();
    }
    const ids = new Set<string>();
    const newItems = parts.items.map(item => {
      const id = item.id ?? randomUUID();
      if (ids.has(id)) throw invalidEvaluationRequest();
      ids.add(id);
      return { ...item, query: item.query.trim(), id };
    });
    const isGenerated = parts.versionSource === 'llm-draft';
    const set: TriggerSet = {
      id: parts.versionId ?? randomUUID(),
      version: parts.versionId ? latest!.set.version : (latest?.set.version ?? 0) + 1,
      createdAt: parts.versionId ? latest!.set.createdAt : time(), description: parts.description ?? '',
      status: isGenerated ? 'drafting' : 'ready', versionSource: parts.versionSource, versionNote: parts.note,
      items: newItems, itemCount: newItems.length,
    };
    const record = { set, readyAt: isGenerated ? now() + 400 : undefined };
    if (parts.versionId) group[group.length - 1] = record;
    else group.push(record);
    owner(context).sets.set(name, group);
    return structuredClone(set);
  }

  return {
    async readStatic(context, name, version) {
      await readSkill(context, name, version);
      const rows = owner(context).statics.get(JSON.stringify([name, version])) ?? [];
      return structuredClone({ latest: rows.at(-1) ?? null, history: [...rows].reverse() });
    },
    async runStatic(context, name, version, key) {
      const { content } = await readSkill(context, name, version);
      const target = JSON.stringify([name, version]);
      return once(context, 'static:' + target, key, target, () => {
        const rows = owner(context).statics.get(target) ?? [];
        const high = !content.trim() || !/^name:/m.test(content) ? 1 : 0;
        const medium = !/^description:/m.test(content) ? 1 : 0;
        const record = { evaluationId: 'static-mock-' + randomUUID(), ranAt: time(), status: 'completed' as const,
          issuesCount: high + medium, severityHistogram: { high, medium, low: 0 }, generator: 'deterministic-mock',
          l2Scores: { scores: { clarity: high ? 60 : 90, completeness: medium ? 50 : 90 } } };
        rows.push(record);
        owner(context).statics.set(target, rows);
        return { evaluationId: record.evaluationId };
      });
    },
    async readTriggerSets(context, name, versionId) {
      await readSkill(context, name);
      const group = owner(context).sets.get(name) ?? [];
      const selected = versionId === undefined ? group.at(-1) : group.find(item => item.set.id === versionId);
      if (!selected && versionId !== undefined) throw missing();
      return structuredClone({ set: selected ? setView(selected) : null,
        versions: [...group].reverse().map(item => { const { items, ...version } = setView(item); return version; }) });
    },
    async saveTriggerSet(context, name, draft, key) {
      await readSkill(context, name);
      return once(context, 'trigger-save:' + name, key, draft, () => storeSet(context, name, { ...draft, versionSource: 'manual' }));
    },
    async uploadTriggerSet(context, name, items, note, key) {
      await readSkill(context, name);
      return once(context, 'trigger-upload:' + name, key, [items, note], () => storeSet(context, name,
        { items, note, versionSource: 'user-upload' }));
    },
    async draftTriggerSet(context, name, modelConfigId, key, skillVersion) {
      await readSkill(context, name, skillVersion);
      return once(context, 'trigger-draft:' + name, key, { modelConfigId, skillVersion }, () => storeSet(context, name,
        { versionSource: 'llm-draft', items: [
          { query: 'Run ' + name + ' with the example supplied in the Skill instructions.', shouldTrigger: true, source: 'llm-draft' },
          { query: 'Convert five kilometers to miles.', shouldTrigger: false, source: 'llm-draft' },
        ] }));
    },
    async deleteTriggerSets(context, name) {
      await readSkill(context, name);
      owner(context).sets.delete(name);
    },
    async listTriggerRuns(context, name, version, limit = 50) {
      await readSkill(context, name, version);
      const group = owner(context).runs.get(name) ?? [];
      return structuredClone([...group].reverse().filter(item => version === undefined || item.result.skillVersion === version)
        .slice(0, limit).map(runView));
    },
    async startTrigger(context, name, command, key) {
      await readSkill(context, name, command.skillVersion);
      return once(context, 'trigger-run:' + name, key, command, () => {
        const state = owner(context);
        const set = state.sets.get(name)?.find(item => item.set.id === command.triggerSetId);
        if (!set) throw missing();
        if (setView(set).status !== 'ready' || !set.set.items.length) throw conflict();
        const group = state.runs.get(name) ?? [];
        if (group.some(item => runView(item).status === 'running')) throw conflict();
        const nameTokens = name.toLowerCase().split(/[^a-z0-9]+/).filter(token => token.length >= 3 && token !== 'mock');
        const results = set.set.items.map(item => {
          const predicted = nameTokens.some(token => item.query.toLowerCase().includes(token));
          const runsTriggered = predicted ? command.runsPerQuery : 0;
          return { itemId: item.id, query: item.query, shouldTrigger: item.shouldTrigger,
            runsTriggered, runsTotal: command.runsPerQuery, pass: (runsTriggered / command.runsPerQuery >= command.triggerThreshold) === item.shouldTrigger };
        });
        const positives = results.filter(item => item.shouldTrigger);
        const negatives = results.filter(item => !item.shouldTrigger);
        const result: TriggerEvaluationRun = { id: randomUUID(), createdAt: time(), status: 'done', skillVersion: command.skillVersion,
          passRate: results.filter(item => item.pass).length / results.length,
          truePositiveRate: positives.length ? positives.filter(item => item.pass).length / positives.length : null,
          falsePositiveRate: negatives.length ? negatives.filter(item => !item.pass).length / negatives.length : null, results };
        const run = { result, readyAt: now() + 1_000, cancelled: false };
        group.push(run);
        state.runs.set(name, group);
        return runView(run);
      });
    },
    async cancelTrigger(context, name, id) {
      await readSkill(context, name);
      const run = owner(context).runs.get(name)?.find(item => item.result.id === id);
      if (!run) throw missing();
      if (runView(run).status === 'running') run.cancelled = true;
      return structuredClone(runView(run));
    },
    async stopOwnedRuns(context) {
      let abortedEvalRuns = 0;
      let cancelledEvalRows = 0;
      for (const runs of owner(context).runs.values()) for (const run of runs) {
        if (runView(run).status !== 'running') continue;
        run.cancelled = true;
        abortedEvalRuns++;
        cancelledEvalRows += run.result.results.length;
      }
      return { abortedEvalRuns, cancelledEvalRows };
    },
  };
}

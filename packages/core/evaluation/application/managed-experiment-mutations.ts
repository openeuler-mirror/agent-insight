import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { AppendExperimentCase, ManagedExperimentMutationService } from '../interfaces/experiment-management-service';
import { matchesExperimentTraceAgent, specificWatchAgent } from '../interfaces/experiment-agent-identity';
import { requestError } from '../validation/evaluation-request-input';
import { readExperimentCaseInputs } from './experiment-case-context';
import { canScoreWithoutTraceOutput, evaluateExperimentCase, getExperimentEvaluators } from './experiments';
import type { ExperimentTraceSource } from '../interfaces/internal/experiments';
import type { ManagedExperimentSnapshot, ManagedExperimentMutationDependencies, Addition } from '../interfaces/internal/managed-experiment-mutations';
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const textKey = (value: string) => value.normalize('NFKC').trim();
const conflict = (code: string, message: string) => requestError(code, 'conflict', message);
const editable = (snapshot: ManagedExperimentSnapshot) => {
  if (snapshot.plan.mode !== 'score_only' || snapshot.plan.comparison) throw conflict('EXPERIMENT_TRACE_MODE_REQUIRED', '仅支持对已有 Trace 的普通实验追加或补扫用例。');
  if (snapshot.state === 'queued' || snapshot.state === 'running' || snapshot.state === 'cancelled') {
    throw conflict('EXPERIMENT_STATE_CONFLICT', '当前实验状态无法追加用例。');
  }
  return snapshot.plan;
};

function traceQuery(trace: ObservationTraceDetail) {
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  const input = root?.attributes.input ?? root?.attributes.query ?? trace.spans.find(span => span.attributes.role === 'user')?.attributes.content;
  return typeof input === 'string' ? textKey(input) : '';
}

function outputSpan(trace: ObservationTraceDetail) {
  const output = (a: ObservationTraceDetail['spans'][number]['attributes']) => a.output ?? (a.role === 'assistant' ? a.content : undefined);
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  if (root && output(root.attributes) != null) return root;
  return [...trace.spans].reverse().find(({ attributes }) => output(attributes) != null);
}

export function createManagedExperimentMutations({ records, datasets, evidence, evaluators, customEvaluators, observation, projection, readTraceSources }: ManagedExperimentMutationDependencies): ManagedExperimentMutationService {
  async function version(context: WorkspaceContext, snapshot: ManagedExperimentSnapshot) {
    const { dataset } = snapshot.plan;
    if (!dataset) return undefined;
    const stored = await datasets.get(context, dataset.id, dataset.revision);
    if (stored.digest !== dataset.digest) throw conflict('EVALUATION_DATASET_CHANGED', '实验使用的评测集版本不匹配。');
    return stored;
  }

  async function append(context: WorkspaceContext, id: string, input: readonly AppendExperimentCase[], key: string, scanning: boolean) {
    const digest = hash([scanning, input]);
    const prior = await records.replay(context, id, key, digest);
    if (prior) return prior;
    const snapshot = await records.read(context, id);
    const plan = editable(snapshot);
    const sourceAgent = plan.sourceAgent ?? specificWatchAgent(plan.watch);
    // The index includes the device-bound enterprise Agent ID even for older generic Jiuwen roots.
    const sources = new Map<string, ExperimentTraceSource>();
    async function loadSources(ids: string[]) {
      if (!sourceAgent || !readTraceSources) return;
      const missing = [...new Set(ids.filter(id => !sources.has(id)))];
      if (!missing.length) return;
      for (const row of await readTraceSources(context, missing)) {
        if (row.traceId) sources.set(row.traceId, row);
      }
    }
    const matchesSource = (trace: ObservationTraceDetail) => {
      if (!sourceAgent) return true;
      const indexed = sources.get(trace.traceId);
      if (indexed && indexed.traceRevision !== trace.revision) return false;
      const root = indexed ?? projection.summarize(trace).find(row => !row.isSubagent);
      return root !== undefined && matchesExperimentTraceAgent(sourceAgent, root.agentName, root.framework, root.platform);
    };
    const dataset = await version(context, snapshot);
    const rows = dataset?.cases ?? [];
    if (scanning && !plan.dataset) {
      throw conflict('EXPERIMENT_DATASET_REQUIRED_FOR_RESCAN', '补扫需要固定评测集以匹配用例。');
    }
    const existing = new Map(plan.evidence.map(item => [item.caseId, item]));
    const candidates = new Map<string, AppendExperimentCase>();
    let reused = 0;
    if (scanning) {
      const byQuery = new Map<string, string[]>();
      for (const row of rows) {
        const query = textKey(row.input);
        byQuery.set(query, [...(byQuery.get(query) ?? []), row.id]);
      }
      let cursor = '';
      let scanned = 0;
      while (scanned < 5000) {
        const page = await observation.listIndexedTraceDetails(context, { cursor, limit: 25, ownReceiptsOnly: true });
        scanned += page.items.length;
        const eligible = page.items.filter(trace => trace.startedAt >= snapshot.createdAt && trace.status === 'success' &&
          byQuery.has(traceQuery(trace)));
        await loadSources(eligible.map(trace => trace.traceId));
        for (const trace of eligible) {
          if (!matchesSource(trace)) continue;
          const matches = byQuery.get(traceQuery(trace));
          if (matches?.length !== 1 || candidates.has(matches[0])) continue;
          const span = outputSpan(trace);
          if (span) candidates.set(matches[0], { caseId: matches[0], traceId: trace.traceId, revision: trace.revision, spanId: span.spanId });
        }
        if (!page.nextCursor) break;
        if (page.nextCursor === cursor || scanned >= 5000) {
          throw requestError('EXPERIMENT_RESCAN_LIMIT', 'payload-too-large', '可扫描的项目 Trace 数超过限制。');
        }
        cursor = page.nextCursor;
      }
    } else for (const selection of input) {
      if (candidates.has(selection.caseId)) throw requestError('EXPERIMENT_CASE_DUPLICATE', 'invalid-input', '同一请求中不能重复追加用例。');
      candidates.set(selection.caseId, selection);
    }
    if (!scanning) await loadSources([...candidates.values()].filter(item => !existing.has(item.caseId)).map(item => item.traceId));
    const byCase = new Map(rows.map(item => [item.id, item]));
    const additions: Addition[] = [];
    const scorers = getExperimentEvaluators(evaluators, plan.evaluators, Boolean(evidence.readTrajectory), plan.customEvaluatorSnapshots, customEvaluators);
    const allowMissingOutput = canScoreWithoutTraceOutput(scorers);
    for (const input of candidates.values()) {
      const old = existing.get(input.caseId);
      if (old) {
        const same = old.traceId === input.traceId && old.revision === input.revision && old.spanId === input.spanId &&
          old.executionSpanId === input.executionSpanId;
        const target = plan.cases.find(item => item.id === input.caseId);
        if (!scanning && (!same || input.referenceOutput !== undefined && input.referenceOutput !== target?.reference)) {
          throw conflict('EXPERIMENT_CASE_ALREADY_SELECTED', '该用例已绑定其他 Trace 或参考答案。');
        }
        reused++;
        continue;
      }
      const row = byCase.get(input.caseId);
      if (plan.dataset && !row) throw requestError('EXPERIMENT_CASE_NOT_FOUND', 'not-found', '固定评测集版本中不存在该用例。');
      const trace = await observation.getTraceDetail(context, input.traceId, input.executionSpanId);
      if (trace.indexing || trace.revision !== input.revision || (row && traceQuery(trace) !== textKey(row.input))) {
        throw conflict('EXPERIMENT_CASE_TRACE_MISMATCH', 'Trace 版本或输入与评测用例不一致。');
      }
      if (sourceAgent && !matchesSource(input.executionSpanId && !sources.has(input.traceId)
        ? await observation.getTraceDetail(context, input.traceId) : trace)) {
        throw conflict('EXPERIMENT_CASE_TRACE_MISMATCH', '所选 Trace 与实验的 Agent 不一致。');
      }
      const saved = await evidence.readOutputs(context, input, 'managed-append:' + hash([id, key, input.traceId, input.revision]));
      const actual = saved.outputs.get(input.spanId);
      if (actual == null && (!allowMissingOutput || !saved.outputs.has(input.spanId))) {
        throw conflict('EXPERIMENT_TRACE_OUTPUT_MISSING', '所选 Span 没有可评分的输出。');
      }
      const recordedInput = (saved.inputForSpan ? saved.inputForSpan(input.spanId) : saved.input) ?? '';
      const frozen = { id: input.caseId, input: row?.input ?? recordedInput,
        ...(plan.customEvaluatorSnapshots?.length && { recordedInput }), datasetInput: row?.input,
        output: actual ?? null, reference: input.referenceOutput ?? row?.expectedOutput ?? '',
        traceId: trace.traceId, artifact: saved.artifact, ...readExperimentCaseInputs(row, dataset?.targetSkill, input.referenceOutput, dataset?.id) };
      const { caseId, traceId, revision, spanId, executionSpanId, referenceOutput } = input;
      additions.push({ selection: { caseId, traceId, revision, spanId, ...(executionSpanId && { executionSpanId }), ...(referenceOutput !== undefined && { referenceOutput }) }, frozen,
        results: snapshot.state === 'draft' ? [] : await evaluateExperimentCase(context, id, frozen, scorers, undefined, undefined,
          evidence.readTrajectory, undefined, plan) });
    }
    if (plan.cases.length + additions.length > 100 ||
        Buffer.byteLength(JSON.stringify([...plan.cases, ...additions.map(entry => entry.frozen)])) > 4 * 1024 * 1024) {
      throw requestError('EXPERIMENT_PLAN_TOO_LARGE', 'payload-too-large', '追加后实验的固定证据超过限制。');
    }
    return records.append(context, id, key, digest, snapshot.revision, snapshot.state, additions, reused);
  }

  return {
    readPlan: async (context: WorkspaceContext, id: string) => (await records.read(context, id)).plan,
    append: (context: WorkspaceContext, id: string, items: readonly AppendExperimentCase[], key: string) => append(context, id, items, key, false),
    rescan: (context: WorkspaceContext, id: string, key: string) => append(context, id, [], key, true),
    remove: records.remove,
    removeCase: records.removeCase,
    listPending: records.listPending,
  };
}

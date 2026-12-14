import { setImmediate } from 'node:timers/promises';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { DatasetGenerationRow } from '../interfaces/internal/dataset-generation-records';
import type { DatasetGenerationProgress, GenerationWindow, TraceDatasetGenerationConfig, TraceDatasetGenerationService } from '../interfaces/dataset-generation-service';
import type { DatasetDraft } from '../interfaces/dataset-service';
import { hash, lexicalSteps, signatureSteps, taskType, type Candidate } from './dataset-sampling';
import { PRODUCTION_POLICY, productionSampleSteps } from './dataset-sampling/production';
import { normalizeSourceUnits } from './dataset-sampling/trace-analysis';
import type { Event, NormalizedUnit, Exclusion } from './dataset-sampling/normalizer';
import { prepareDatasetWrite } from './datasets';
import { requestError } from '../validation/evaluation-request-input';
import type { DatasetGenerationOptions } from '../interfaces/internal/dataset-generation-options';

const stages = ['queued', 'read', 'dedup', 'stratify', 'sample', 'convert', 'save', 'complete', 'failed'] as const;
const maxScanned = 10_000;
const maxSourceBytes = 8 * 1024 * 1024;
const day = 86_400_000;
const stageCount = 7;
type Summary = NonNullable<DatasetGenerationProgress['summary']>;
type Stage = DatasetGenerationProgress['stage'];
type Source = {
  traceId: string;
  revision: string;
} & ({ units: NormalizedUnit[]; exclusions: Exclusion[] } | { input: string; output: string; cells: string[] } | { exclusion: string });

const text = (...values: unknown[]) => values.find((item): item is string => typeof item === 'string' && !!item.trim());

function identify(trace: ObservationTraceDetail) {
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  if (!root) return;
  const attrs = root.attributes;
  const platform = text(attrs['agent.framework'], attrs['agent_insight.framework'], attrs.framework, attrs.platform) ?? 'otlp';
  const name = text(attrs['agent.name'], attrs['gen_ai.agent.name'], attrs.agentName, attrs['service.name']);
  if (!name) return;
  return { platform, name, agentKey: hash([platform, name]).slice(0, 32), root };
}

function source(trace: ObservationTraceDetail, root: NonNullable<ReturnType<typeof identify>>['root'], platform: string): Source {
  const ref = { traceId: trace.traceId, revision: trace.revision };
  const attrs = root.attributes;
  const query = text(attrs.input, attrs.query, attrs['input.value']) ?? '';
  const result = text(attrs.output, attrs.finalResult, attrs['output.value']) ?? '';
  const timestamp = (nanos?: string) => nanos ? new Date(Number(BigInt(nanos) / 1_000_000n)).toISOString() : undefined;
  const members = trace.spans.filter(span => span.spanId !== root.spanId).sort((a, b) =>
    BigInt(a.startTimeUnixNano) < BigInt(b.startTimeUnixNano) ? -1 : BigInt(a.startTimeUnixNano) > BigInt(b.startTimeUnixNano) ? 1 :
      Number(b.attributes.role === 'user') - Number(a.attributes.role === 'user'));
  const events: Event[] = members.map(span => {
    const a = span.attributes;
    const tool = text(a['gen_ai.tool.name'], a.toolName);
    const content = text(a.content, a['agent_insight.framework.output'], a['output.value']);
    const role = text(a.role) ?? (a['agent_insight.framework.output'] ? 'assistant' : undefined);
    return { role, content, timestamp: timestamp(span.startTimeUnixNano), completedAt: timestamp(span.endTimeUnixNano),
      channel: text(a.channel), finishReason: text(a['gen_ai.response.finish_reason'], a.finishReason),
      traceId: span.traceId, spanId: span.spanId, toolNames: tool ? [tool] : undefined,
      failed: a['tool.status'] === 'error' || a.failed === true, retry: a.retry === true, delegated: a.delegated === true,
      subagent: Boolean(a.subagentSessionId), nonText: a.content !== undefined && typeof a.content !== 'string',
      truncated: a.truncated === true || Boolean(content && (content.length > 200_000 || content.includes('\0'))) };
  });
  if (!events.some(event => event.role === 'user') && query) events.unshift({ role: 'user', content: query });
  if (!events.some(event => event.role === 'assistant') && result) events.push({ role: 'assistant', content: result });
  if (trace.indexing || attrs.truncated === true || attrs['agent_insight.truncated'] === true ||
      [query, result].some(value => value.length > 200_000 || value.includes('\0'))) return { ...ref, exclusion: 'TRUNCATED' };
  return { ...ref, ...normalizeSourceUnits({ query, finalResult: result, completed: trace.status === 'success',
    failed: trace.status !== 'success', events, isSubagent: Boolean(attrs.subagentSessionId),
    platform }) };
}

export function createNativeDatasetGeneration({ datasets, listTraceDetails, records, reporter, leaseMs, maxDatasetBytes, now = Date.now }: DatasetGenerationOptions):
  TraceDatasetGenerationService & { workOnce(context: WorkspaceContext): Promise<boolean> } {
  async function* available(context: WorkspaceContext, window: GenerationWindow, renew?: () => Promise<void>) {
    let cursor = '';
    let count = 0;
    const from = window.from ?? new Date(now() - 7 * day).toISOString();
    const to = window.to ?? new Date(now()).toISOString();
    while (true) {
      await renew?.();
      const page = await listTraceDetails(context, { cursor, limit: 25, ownReceiptsOnly: true, fullyIndexedOnly: true });
      count += page.items.length;
      if (count > maxScanned) {
        throw requestError('DATASET_GENERATION_TRACE_LIMIT', 'invalid-content', '项目归档 Trace 超出当前生成扫描上限。');
      }
      for (const trace of page.items) {
        if (trace.startedAt < from || trace.startedAt >= to) continue;
        const identity = identify(trace);
        if (identity) yield { trace, ...identity };
      }
      if (!page.nextCursor) return;
      if (page.nextCursor === cursor) throw new Error('Trace pagination did not advance');
      cursor = page.nextCursor;
    }
  }

  async function generate(context: WorkspaceContext, id: string, config: TraceDatasetGenerationConfig,
    inputs: readonly Source[], checkpoint: (stage: Stage) => Promise<void>) {
    const summary: Summary = { version: 1, sourceTraces: inputs.length, retainedTraces: 0,
      candidateCount: 0, duplicateCount: 0, sampledOutCount: null, exclusions: [] };
    const exclusions = new Map<string, { code: string; traceCount: number; turnCount: number }>();
    const candidates = new Map<string, { candidate: Candidate; input: string; output: string }>();
    const answers = new Map<string, string>();
    const signatures = new Map<string, Pick<Candidate, 'signature' | 'lexical'>>();
    let retainedTraces = 0;
    let duplicates = 0;
    const compute = async <T>(steps: Generator<void, T>, stage: Stage) => {
      let renewedAt = Date.now();
      let step = steps.next();
      while (!step.done) {
        await setImmediate();
        if (Date.now() - renewedAt >= leaseMs / 3) {
          await checkpoint(stage);
          renewedAt = Date.now();
        }
        step = steps.next();
      }
      return step.value;
    };
    await checkpoint('dedup');
    for (const [index, input] of inputs.entries()) {
      if (index % 20 === 0) await checkpoint('dedup');
      // Old leases can contain a single pre-normalized pair or exclusion.
      const snapshot = 'units' in input ? input : 'exclusion' in input
        ? { units: [], exclusions: [{ code: input.exclusion, turnCount: 1 }] }
        : { units: [{ input: input.input, reference_output: input.output, cells: input.cells, knownDimensions: input.cells.length }], exclusions: [] };
      const reasons = new Set<string>();
      for (const { code, turnCount } of snapshot.exclusions) {
        const count = exclusions.get(code) ?? { code, traceCount: 0, turnCount: 0 };
        if (!reasons.has(code)) count.traceCount++;
        reasons.add(code);
        count.turnCount += turnCount;
        exclusions.set(code, count);
      }
      if (snapshot.units.length) retainedTraces++;
      for (const [turn, unit] of snapshot.units.entries()) {
        const key = hash([unit.input, unit.reference_output]);
        const path = { key: hash([input.traceId, input.revision, turn]), cells: unit.cells, knownDimensions: unit.knownDimensions };
        const prior = candidates.get(key);
        if (prior) {
          duplicates++;
          prior.candidate.paths.push(path);
          continue;
        }
        const inputKey = hash(unit.input);
        let features = signatures.get(inputKey);
        if (!features) {
          features = { signature: await compute(signatureSteps(unit.input, PRODUCTION_POLICY.seed), 'dedup'),
            lexical: await compute(lexicalSteps(unit.input), 'dedup') };
          signatures.set(inputKey, features);
        }
        candidates.set(key, { candidate: { key, inputKey, task: taskType(unit.input), ...features, paths: [path] },
          input: unit.input, output: unit.reference_output });
        answers.set(key, unit.reference_output);
      }
    }
    if (!candidates.size) throw requestError('DATA_GENERATION_NO_CASES', 'invalid-content', '所选 Trace 中没有可完整配对的问答。');

    await checkpoint('stratify');
    const samples = [...candidates.values()].map(item => item.candidate);
    await checkpoint('sample');
    const { selected } = await compute(productionSampleSteps(samples, answers, config.limit), 'sample');
    await checkpoint('convert');
    const draft: DatasetDraft = {
      name: config.name, description: config.description, targetAgent: config.agentKey, cases: selected.map(({ key }) => {
        const item = candidates.get(key)!;
        return { id: key, input: item.input, expectedOutput: item.output };
      }),
    };
    const data = await prepareDatasetWrite(context, id, draft, config.requestId, { maxDocumentBytes: maxDatasetBytes });
    return { data, summary: { ...summary, retainedTraces, duplicateCount: duplicates, candidateCount: candidates.size + duplicates,
      sampledOutCount: candidates.size - selected.length, exclusions: [...exclusions.values()].sort((a, b) => a.code.localeCompare(b.code)) } };
  }

  function progress(row: DatasetGenerationRow): DatasetGenerationProgress {
    const config = JSON.parse(row.config_json) as TraceDatasetGenerationConfig;
    const state = row.status === 'published' || row.status === 'failed' ? row.status : 'generating';
    return {
      datasetId: row.dataset_id, jobId: row.job_id, status: state, stage: row.stage,
      stageIndex: Math.min(stageCount - 1, stages.indexOf(row.stage)), totalStages: stageCount,
      generatedCount: row.generated_count, summary: row.summary_json ? JSON.parse(row.summary_json) as Summary : null,
      error: row.error_json ? JSON.parse(row.error_json) as DatasetGenerationProgress['error'] : null,
      generationConfig: config, canCancel: state === 'generating', canReturn: true, canFinish: state === 'published',
    };
  }

  return {
    datasets,
    recognizesDataset: (context, id) => records.exists(context, id),
    async options(context, window, filter) {
      const platforms = new Set<string>();
      const agents = new Map<string, { agentKey: string; name: string; traceCount: number }>();
      for await (const { trace, platform, agentKey, name } of available(context, window)) {
        if (trace.status !== 'success') continue;
        platforms.add(platform);
        if (filter !== undefined && filter !== platform) continue;
        const current = agents.get(agentKey) ?? { agentKey, name, traceCount: 0 };
        current.traceCount++;
        agents.set(agentKey, current);
      }
      return {
        platforms: [...platforms].sort().map(id => ({ id, label: id === 'otlp' ? 'OpenTelemetry' : id })),
        agents: [...agents.values()].sort((a, b) => b.traceCount - a.traceCount || a.name.localeCompare(b.name)),
      };
    },
    async start(context, config) {
      if (Date.parse(config.to) - Date.parse(config.from) > 30 * day) throw requestError(
        'DATASET_GENERATION_WINDOW_INVALID', 'invalid-input', '生成评测集的时间范围最多为 30 天。');
      return records.start(context, config, hash(config));
    },
    async progress(context, id) {
      return progress(await records.get(context, id));
    },
    releaseSummary: records.releaseSummary,
    cancel: (context, id) => records.remove(context, id, true),
    delete: (context, id, revision) => records.remove(context, id, false, revision),
    readDeletion: records.readDeletion,
    async workOnce(context) {
      const claimed = await records.claim(context, leaseMs);
      if (!claimed) return false;
      const { row, lease } = claimed;
      const ownerContext = { ...context, principalId: row.owner_id };
      const lost = Symbol('dataset-generation-lease-lost');
      async function checkpoint(stage: Stage, snapshot?: string) {
        context.signal?.throwIfAborted();
        if (!await records.checkpoint(ownerContext, lease, stage, snapshot)) throw lost;
      }
      try {
        const config = JSON.parse(row.config_json) as TraceDatasetGenerationConfig;
        let inputs: Source[];
        if (row.source_json !== null) {
          inputs = JSON.parse(row.source_json) as Source[];
        } else {
          inputs = [];
          let bytes = 0;
          for await (const { trace, root, platform, agentKey } of available(ownerContext, config, () => checkpoint('read'))) {
            if (platform !== config.platform || agentKey !== config.agentKey) continue;
            const input = source(trace, root, platform);
            bytes += Buffer.byteLength(JSON.stringify(input));
            if (bytes > maxSourceBytes) throw requestError('DATASET_GENERATION_SOURCE_LIMIT', 'payload-too-large', '待处理 Trace 过多，请缩小时间范围。');
            inputs.push(input);
          }
          await checkpoint('read', JSON.stringify(inputs));
        }
        const result = await generate(ownerContext, row.dataset_id, config, inputs, checkpoint);
        await checkpoint('save');
        await records.publish(ownerContext, lease, result.data, result.summary);
      } catch (error) {
        if (error !== lost && !context.signal?.aborted) {
          const { response } = reporter.capture(error, { requestId: context.requestId, module: 'evaluation', jobId: row.job_id });
          await records.fail(ownerContext, lease, { code: response.code, message: response.message,
            requestId: response.request_id, errorId: response.error_id });
        }
      }
      return true;
    },
  };
}

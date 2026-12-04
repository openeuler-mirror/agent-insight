import { setImmediate } from 'node:timers/promises';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { DatasetGenerationRecords } from '../adapters/dataset-generation-postgresql';
import type { DatasetGenerationProgress, GenerationWindow, TraceDatasetGenerationConfig, TraceDatasetGenerationService } from '../interfaces/dataset-generation-service';
import type { DatasetDraft, DatasetService } from '../interfaces/dataset-service';
import { hash, lexicalSteps, normalizeText, signatureSteps, taskType, type Candidate } from './dataset-sampling';
import { PRODUCTION_POLICY, productionSampleSteps } from './dataset-sampling/production';
import { prepareDatasetWrite } from './datasets';
import { requestError } from '../validation/evaluation-request-input';

const stages = ['queued', 'read', 'dedup', 'stratify', 'sample', 'convert', 'save', 'complete', 'failed'] as const;
const maxScanned = 5_000;
const maxSourceBytes = 8 * 1024 * 1024;
const day = 86_400_000;
const stageCount = 7;
type Summary = NonNullable<DatasetGenerationProgress['summary']>;
type Stage = DatasetGenerationProgress['stage'];
type ReadTraceDetails = (context: WorkspaceContext, query: {
  cursor: string; limit: number; ownReceiptsOnly: boolean;
}) => Promise<{ items: readonly ObservationTraceDetail[]; nextCursor?: string }>;
type Source = {
  traceId: string;
  revision: string;
} & ({ input: string; output: string; cells: string[] } | {
  exclusion: 'EXECUTION_NOT_SUCCESSFUL' | 'CONTEXT_UNCONFIRMED' | 'MISSING_TEXT' | 'TRUNCATED';
});
interface Options {
  datasets: DatasetService;
  listTraceDetails: ReadTraceDetails;
  records: DatasetGenerationRecords;
  reporter: ErrorReporter;
  leaseMs: number;
  now?: () => number;
}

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

function source(trace: ObservationTraceDetail, root: NonNullable<ReturnType<typeof identify>>['root']): Source {
  const ref = { traceId: trace.traceId, revision: trace.revision };
  if (trace.status !== 'success') return { ...ref, exclusion: 'EXECUTION_NOT_SUCCESSFUL' };
  const attrs = root.attributes;
  if (trace.indexing || attrs.truncated === true || attrs['agent_insight.truncated'] === true) return { ...ref, exclusion: 'TRUNCATED' };
  const members = trace.spans.filter(span => span.parentSpanId === root.spanId);
  const users = members.filter(span => span.attributes.role === 'user');
  if (users.length > 1) return { ...ref, exclusion: 'CONTEXT_UNCONFIRMED' };
  const endings = members.filter(span => typeof span.attributes['agent_insight.framework.output'] === 'string');
  const final = endings.reduce<(typeof endings)[number] | undefined>((latest, item) =>
    !latest || BigInt(item.startTimeUnixNano) > BigInt(latest.startTimeUnixNano) ? item : latest, undefined);
  const input = text(attrs.input, attrs.query, attrs['input.value'], users[0]?.attributes.content);
  const output = text(attrs.output, attrs.finalResult, attrs['output.value'], final?.attributes['agent_insight.framework.output']);
  if (!input || !output) return { ...ref, exclusion: 'MISSING_TEXT' };
  if (input.length > 200_000 || output.length > 200_000 || input.includes('\0') || output.includes('\0')) {
    return { ...ref, exclusion: 'TRUNCATED' };
  }
  const cells = [
    ...new Set(trace.spans.flatMap(span => {
      const values = span.attributes;
      return [text(values['gen_ai.tool.name'], values.toolName), text(values['gen_ai.response.model'], values.model)].filter(
        (value): value is string => value !== undefined);
    })),
  ].sort().slice(0, 32);
  return { ...ref, input: normalizeText(input), output: normalizeText(output), cells };
}

export function createNativeDatasetGeneration({ datasets, listTraceDetails, records, reporter, leaseMs, now = Date.now }: Options):
  TraceDatasetGenerationService & { workOnce(context: WorkspaceContext): Promise<boolean> } {
  async function* available(context: WorkspaceContext, window: GenerationWindow, renew?: () => Promise<void>) {
    let cursor = '';
    let count = 0;
    const from = window.from ?? new Date(now() - 7 * day).toISOString();
    const to = window.to ?? new Date(now()).toISOString();
    while (true) {
      await renew?.();
      const page = await listTraceDetails(context, { cursor, limit: 25, ownReceiptsOnly: true });
      count += page.items.length;
      if (count > maxScanned) {
        throw requestError('DATASET_GENERATION_TRACE_LIMIT', 'invalid-content', '项目归档 Trace 超出当前生成扫描上限。');
      }
      for (const trace of page.items) {
        if (trace.startedAt < from || trace.startedAt > to) continue;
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
      if ('exclusion' in input) {
        const count = exclusions.get(input.exclusion) ?? { code: input.exclusion, traceCount: 0, turnCount: 0 };
        count.traceCount++;
        count.turnCount++;
        exclusions.set(input.exclusion, count);
        continue;
      }
      retainedTraces++;
      const key = hash([input.input, input.output]);
      const path = { key: hash([input.traceId, input.revision]), cells: input.cells, knownDimensions: input.cells.length };
      const prior = candidates.get(key);
      if (prior) {
        duplicates++;
        prior.candidate.paths.push(path);
        continue;
      }
      const inputKey = hash(input.input);
      let features = signatures.get(inputKey);
      if (!features) {
        features = { signature: await compute(signatureSteps(input.input, PRODUCTION_POLICY.seed), 'dedup'),
          lexical: await compute(lexicalSteps(input.input), 'dedup') };
        signatures.set(inputKey, features);
      }
      candidates.set(key, { candidate: { key, inputKey, task: taskType(input.input), ...features, paths: [path] },
        input: input.input, output: input.output });
      answers.set(key, input.output);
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
    const data = await prepareDatasetWrite(context, id, draft, config.requestId, {});
    return { data, summary: { ...summary, retainedTraces, duplicateCount: duplicates, candidateCount: retainedTraces,
      sampledOutCount: candidates.size - selected.length, exclusions: [...exclusions.values()].sort((a, b) => a.code.localeCompare(b.code)) } };
  }

  function progress(row: Awaited<ReturnType<DatasetGenerationRecords['get']>>): DatasetGenerationProgress {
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
      for await (const identity of available(context, window)) {
        const { platform, agentKey, name } = identity;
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
    delete: (context, id) => records.remove(context, id, false),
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
            const input = source(trace, root);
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

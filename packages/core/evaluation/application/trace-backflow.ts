import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ObservationTraceDetail } from '../../observation/interfaces/trace-service';
import type { DatasetCase, DatasetDraft, DatasetField, DatasetService, DatasetValue } from '../interfaces/dataset-service';
import type { DatasetBackflowReceipt, DatasetBackflowRequest, EvaluationRequestService, TraceBackflowSource, TraceCaseDraft } from '../interfaces/evaluation-requests-service';
import { maxDatasetBytes } from '../validation/dataset-input';
import { evaluationOperationKey, invalidEvaluationRequest, requestError } from '../validation/evaluation-request-input';
import { traceValues } from './evaluation-requests';

type Changes = Omit<DatasetBackflowReceipt, 'datasetId' | 'revision'>;
export type DatasetBackflowPlan = Changes & (
  { kind: 'create'; document: DatasetDraft } |
  { kind: 'replace'; datasetId: string; revision: string; document: DatasetDraft } |
  { kind: 'none'; datasetId: string; revision: string }
);

export interface DatasetBackflowOperation {
  readonly digest: string;
  readonly plan: DatasetBackflowPlan;
}

export interface DatasetBackflowJournal {
  read(context: WorkspaceContext, key: string): Promise<DatasetBackflowOperation | undefined>;
  reserve(context: WorkspaceContext, key: string, operation: DatasetBackflowOperation): Promise<DatasetBackflowOperation>;
}

export type SelectBackflowExecutionTrace = (trace: ObservationTraceDetail, spanId: string) => ObservationTraceDetail | undefined;

const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');

function text(value: DatasetValue | undefined) {
  return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
}

function firstMappedValue(
  values: Record<string, DatasetValue>,
  mappings: DatasetBackflowRequest['fieldMappings'],
  source: 'input' | 'output' | 'trace',
) {
  const mapping = mappings.find(item => item.source === source && Object.hasOwn(values, item.key));
  return mapping ? values[mapping.key] : undefined;
}

function mergeFields(existing: readonly DatasetField[], additions: readonly DatasetField[]) {
  const byKey = new Map(existing.map(item => [item.key, item]));
  for (const field of additions) {
    const found = byKey.get(field.key);
    if (found && (found.type !== field.type || found.label !== field.label)) throw invalidEvaluationRequest();
    byKey.set(field.key, field);
  }
  return [...byKey.values()];
}

export function createTraceBackflow(
  readTrace: (context: WorkspaceContext, id: string) => Promise<ObservationTraceDetail>,
  datasets: DatasetService,
  journal?: DatasetBackflowJournal,
  selectExecutionTrace?: SelectBackflowExecutionTrace,
): Pick<EvaluationRequestService, 'prepareTraceDraft' | 'saveBackflow'> {
  async function prepareTraceDraft(context: WorkspaceContext, source: TraceBackflowSource): Promise<TraceCaseDraft> {
    const trace = await readTrace(context, source.traceId);
    if (source.revision !== undefined && trace.revision !== source.revision) {
      throw requestError('EVALUATION_TRACE_CHANGED', 'conflict', 'Trace 已更新，请先读取当前版本。');
    }
    const scoped = source.spanId === undefined ? trace : selectExecutionTrace?.(trace, source.spanId);
    const selected = source.spanId === undefined ? undefined : scoped?.spans.find(span => span.spanId === source.spanId);
    if (!scoped || (source.spanId !== undefined && !selected)) {
      throw requestError('EVALUATION_TRACE_SPAN_NOT_FOUND', 'not-found', 'Trace 中没有找到指定的子 Agent 执行。');
    }
    const selectedSpanIds = selected ? new Set(scoped.spans.map(span => span.spanId)) : undefined;
    const spans = selectedSpanIds ? trace.spans.filter(span => selectedSpanIds.has(span.spanId)).map(span =>
      span.spanId === scoped.rootSpanId ? { ...span, parentSpanId: undefined } : span) : trace.spans;
    const extracted = traceValues({ ...scoped, spans });
    const lastReply = selected ? scoped.spans.filter(span => span.attributes.role === 'assistant')
      .reduce<typeof selected | undefined>((latest, span) => !latest || BigInt(latest.startTimeUnixNano) <= BigInt(span.startTimeUnixNano) ? span : latest, undefined) : undefined;
    const values = selected ? { ...extracted,
      input: (selected.attributes.query ?? selected.attributes.input ?? selected.attributes['input.value'] ?? extracted.input) as DatasetValue,
      output: (selected.attributes.finalResult ?? selected.attributes.output ?? selected.attributes['output.value'] ??
        lastReply?.attributes.output ?? lastReply?.attributes['output.value'] ?? lastReply?.attributes.content ?? null) as DatasetValue,
    } : extracted;
    return { source: { traceId: trace.traceId, revision: trace.revision, ...(selected && { spanId: selected.spanId }) }, values,
      warnings: values.output === null ? ['TRACE_OUTPUT_MISSING'] : [] };
  }

  async function prepare(context: WorkspaceContext, input: DatasetBackflowRequest): Promise<DatasetBackflowPlan> {
    const { target } = input;
    const original = target.mode === 'existing' ? await datasets.get(context, target.datasetId, target.revision) : undefined;
    const fields = mergeFields(original?.fields ?? [], target.mode === 'new' ? target.fields : target.newFields ?? []);
    const byKey = new Map(fields.map(field => [field.key, field]));
    const mappings = new Map(input.fieldMappings.map(item => [item.key, item.source]));
    if (mappings.size !== input.fieldMappings.length || [...mappings.keys()].some(key => !byKey.has(key))) throw invalidEvaluationRequest();
    const cases = new Map<string, DatasetCase>((original?.cases ?? []).map(item => [item.id, item]));
    const caseIds: string[] = [];
    for (const row of input.cases) {
      const draft = await prepareTraceDraft(context, row.source);
      const id = 'trace-' + hash(draft.source).slice(0, 32);
      if (cases.has(id)) continue;
      if (Object.keys(row.values).some(key => !byKey.has(key))) throw invalidEvaluationRequest();
      const values = Object.fromEntries(fields.flatMap(field => {
        const source = mappings.get(field.key);
        const value = Object.hasOwn(row.values, field.key) ? row.values[field.key] :
          source && source !== 'none' ? draft.values[source] : undefined;
        if (value === undefined || (value === null && field.type !== 'json')) return [];
        return [[field.key, field.type === 'text' ? text(value) : value]];
      }));
      const inputValue = firstMappedValue(values, input.fieldMappings, 'input');
      const outputValue = firstMappedValue(values, input.fieldMappings, 'output');
      cases.set(id, { id, input: text(inputValue ?? draft.values.input) || draft.source.traceId,
        expectedOutput: text(outputValue === undefined ? draft.values.output : outputValue),
        trajectory: text(firstMappedValue(values, input.fieldMappings, 'trace')), evaluationFocus: '', tags: [], values });
      caseIds.push(id);
    }
    const changes: Changes = { caseIds, inserted: caseIds.length, skippedDuplicates: input.cases.length - caseIds.length,
      addedFields: fields.length - (original?.fields.length ?? 0) };
    const document = {
      name: original?.name ?? (target.mode === 'new' ? target.name : ''),
      description: original?.description ?? (target.mode === 'new' ? target.description : undefined),
      targetAgent: original?.targetAgent, targetSkill: original?.targetSkill, datasetKind: original?.datasetKind,
      tags: original?.tags, fields, cases: [...cases.values()],
    };
    if (Buffer.byteLength(JSON.stringify(document)) > maxDatasetBytes) {
      throw requestError('DATASET_PAYLOAD_TOO_LARGE', 'payload-too-large', '评测集超过大小限制。');
    }
    if (target.mode === 'new') return { kind: 'create', document, ...changes };
    const dataset = { datasetId: target.datasetId, revision: target.revision };
    if (!changes.inserted && !changes.addedFields) return { kind: 'none', ...dataset, ...changes };
    return { kind: 'replace', ...dataset, document, ...changes };
  }

  async function apply(context: WorkspaceContext, plan: DatasetBackflowPlan, key: string): Promise<DatasetBackflowReceipt> {
    const changes = { caseIds: plan.caseIds, inserted: plan.inserted, skippedDuplicates: plan.skippedDuplicates, addedFields: plan.addedFields };
    if (plan.kind === 'none') return { ...changes, datasetId: plan.datasetId, revision: plan.revision };
    const datasetKey = 'backflow:' + hash(key);
    const dataset = plan.kind === 'create' ? await datasets.create(context, plan.document, datasetKey)
      : await datasets.replace(context, plan.datasetId, plan.revision, plan.document, datasetKey);
    return { ...changes, datasetId: dataset.id, revision: dataset.revision };
  }

  return {
    prepareTraceDraft,
    async saveBackflow(context, input, key) {
      evaluationOperationKey(key);
      if (!journal) return apply(context, await prepare(context, input), key);
      const digest = hash(input);
      const saved = (await journal.read(context, key)) ?? await journal.reserve(context, key, { digest, plan: await prepare(context, input) });
      if (saved.digest !== digest) throw requestError('EVALUATION_REQUEST_CONFLICT', 'conflict', '幂等键已用于其他请求。');
      return apply(context, saved.plan, key);
    },
  };
}

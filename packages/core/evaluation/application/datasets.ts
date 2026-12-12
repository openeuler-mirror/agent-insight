import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { BenchmarkFaultMode } from '../interfaces/benchmark-service';
import type {
  DatasetCase, DatasetDocument, DatasetDraftService, DatasetField, DatasetFieldType, DatasetService,
  DatasetValue,
} from '../interfaces/dataset-service';
import { datasetError, serializeDatasetDocument, validateDatasetMetadata } from '../validation/dataset-input';
import { conversationTurns } from '../validation/dataset-jsonl';
import type { DatasetServiceOptions, DatasetWrite, DatasetPersistence } from '../interfaces/internal/dataset-persistence';

const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const fieldTypes = new Set<DatasetFieldType>(['text', 'number', 'boolean', 'json']);

function invalid(code: string, message: string): never {
  throw datasetError(code, 'invalid-content', message);
}

function record(value: unknown, code: string, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    invalid(code, message);
  }
  return value as Record<string, unknown>;
}

function supportedFields(value: Record<string, unknown>, allowed: readonly string[], code: string, label: string) {
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid(code, `${label}包含此入口尚不支持的字段。`);
}

function text(value: unknown, max: number | undefined, code: string, name: string, required = false): string {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.includes('\0') || (max !== undefined && value.length > max) || (required && !value.trim())) {
    invalid(code, max === undefined ? `${name} 格式错误。` : `${name} 格式错误，最多 ${max} 个字符。`);
  }
  return value as string;
}

function array(value: unknown, max: number, code: string, label: string): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) invalid(code, `${label}必须是数组，最多 ${max} 项。`);
  return value;
}

function tags(value: unknown, code: string): string[] {
  return [...new Set(array(value, 40, code, '标签').map(tag => text(tag, 80, code, '标签', true).trim()))];
}

function fields(value: unknown): DatasetField[] {
  const code = 'DATASET_INVALID_FIELD';
  const seen = new Set<string>();
  const labels = new Set<string>();
  return array(value, 50, code, '自定义字段').map(item => {
    const field = record(item, code, '字段必须是对象。');
    supportedFields(field, ['key', 'label', 'type'], code, '自定义字段');
    const key = text(field.key, 80, code, '字段键', true).trim();
    const label = text(field.label, 80, code, '字段名称', true).trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_.-]*$/u.test(key) || seen.has(key) || labels.has(label)) {
      invalid(code, '自定义字段的键和名称必须唯一，键须以英文字母或下划线开头。');
    }
    if (typeof field.type !== 'string' || !fieldTypes.has(field.type as DatasetFieldType)) invalid(code, '未知的字段类型。');
    seen.add(key);
    labels.add(label);
    return { key, label, type: field.type as DatasetFieldType };
  });
}

function jsonValue(value: unknown, depth = 0): DatasetValue {
  const code = 'DATASET_INVALID_CASE';
  if (depth > 12) invalid(code, 'Case 的 JSON 字段嵌套过深。');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') return text(value, 200_000, code, 'Case 的 JSON 文本');
  if (Array.isArray(value)) return array(value, 1000, code, 'Case 的 JSON 数组').map(item => jsonValue(item, depth + 1));
  const object = record(value, code, 'Case 包含无效 JSON。');
  const keys = Object.keys(object).sort();
  if (keys.length > 1000) invalid(code, 'Case 的 JSON 对象字段过多。');
  return Object.fromEntries(keys.map(key => [key, jsonValue(object[key], depth + 1)]));
}

function faultFields(values: Record<string, unknown>, catalog: ReadonlyMap<string, BenchmarkFaultMode>) {
  const modeId = values.fault_injection_type;
  if (typeof modeId !== 'string' || !modeId.trim()) {
    invalid('DATASET_FAULT_MODE_REQUIRED', '每条可靠性用例都需要设置故障模式。');
  }
  const mode = catalog.get(modeId);
  if (!mode) invalid('DATASET_FAULT_MODE_UNKNOWN', '请从故障模式列表选择已登记的模式。');
  if (Object.hasOwn(values, 'submode') && !mode.submodes.some(item => item.id === values.submode)) {
    invalid('DATASET_FAULT_SUBMODE_INVALID', '此子模式不适用于所选故障模式。');
  }
  for (const parameter of mode.parameters) {
    const value = Object.hasOwn(values, parameter.key) ? values[parameter.key] : undefined;
    if (value === undefined && !parameter.required) continue;
    const typeValid = parameter.type === 'integer' ? typeof value === 'number' && Number.isSafeInteger(value)
      : typeof value === parameter.type;
    const rangeValid = typeof value !== 'number' || Number.isFinite(value)
      && (parameter.min === undefined || value >= parameter.min)
      && (parameter.max === undefined || value <= parameter.max);
    if (!typeValid || !rangeValid) {
      invalid('DATASET_FAULT_PARAMETER_INVALID', '请核对所选故障模式的必填参数、类型和范围。');
    }
  }
  return new Set(['fault_injection_type', 'submode', ...mode.parameters.map(parameter => parameter.key)]);
}

function cases(entries: readonly unknown[], customFields: readonly DatasetField[],
  catalog?: ReadonlyMap<string, BenchmarkFaultMode>): DatasetCase[] {
  const code = 'DATASET_INVALID_CASE';
  const keys = new Map(customFields.map(field => [field.key, field.type]));
  const seen = new Set<string>();
  return entries.map((item, index) => {
    const entry = record(item, code, 'Case 必须是对象。');
    supportedFields(entry, ['id', 'input', 'expectedOutput', 'evaluationFocus', 'tags', 'trajectory', 'values', 'traceSource', 'rootCauses', 'rootCauseMeta'], code, 'Case');
    const id = text(entry.id ?? `case-${index + 1}`, 120, code, 'Case 编号', true).trim();
    if (seen.has(id)) invalid(code, '同一评测集的 Case 编号必须唯一。');
    seen.add(id);
    const raw = record(entry.values ?? {}, code, 'Case 自定义值必须是对象。');
    let traceSource: DatasetCase['traceSource'];
    if (entry.traceSource !== undefined) {
      const source = record(entry.traceSource, code, 'Case 的 Trace 来源无效。');
      traceSource = { taskId: text(source.taskId, 512, code, 'taskId', true), traceId: text(source.traceId, 128, code, 'traceId', true),
        revision: text(source.revision, 128, code, 'revision', true), ...(source.spanId !== undefined && { spanId: text(source.spanId, 128, code, 'spanId', true) }) };
    }
    const faultKeys = catalog && faultFields(raw, catalog);
    const values = Object.fromEntries(Object.keys(raw).sort().map(key => {
      const kind = keys.get(key);
      const val = raw[key];
      if (faultKeys?.has(key)) return [key, jsonValue(val)];
      if (!kind || (kind === 'text' && typeof val !== 'string') ||
        (kind === 'number' && typeof val !== 'number') || (kind === 'boolean' && typeof val !== 'boolean')) {
        invalid(code, 'Case 的自定义字段未定义或类型不匹配。');
      }
      return [key, jsonValue(val)];
    }));
    const turns = keys.get('turns') === 'json' && Object.hasOwn(values, 'turns')
      ? conversationTurns(values.turns, path => invalid(code, `Case 的 ${path} 格式错误。`)) : undefined;
    const inputValue = entry.input ?? (!catalog ? values.input : undefined);
    const outputValue = entry.expectedOutput ?? (!catalog ? values.reference_output : undefined);
    const traceValue = entry.trajectory ?? (!catalog ? values.trajectory ?? values.trace : undefined);
    const trajectory = text(typeof traceValue === 'object' && traceValue !== null ? JSON.stringify(traceValue) : traceValue, undefined, code, '参考轨迹');
    const expectedOutput = turns?.at(-1)?.expectedOutput ?? text(outputValue, 200_000, code, '参考输出');
    const hasValue = Object.entries(values).filter(([key]) => !['input', 'reference_output', 'trajectory', 'trace'].includes(key)).some(([, value]) => typeof value === 'string' ? Boolean(value.trim())
      : value !== null && (typeof value !== 'object' || Object.keys(value).length > 0));
    const input = turns?.[0].input ?? text(inputValue ?? '', 200_000, code, '输入', Boolean(catalog) || !(expectedOutput.trim() || trajectory.trim() || hasValue));
    if (!catalog) {
      if (Object.hasOwn(values, 'input')) values.input = input;
      if (Object.hasOwn(values, 'reference_output')) values.reference_output = expectedOutput;
    }
    return {
      id, input, ...(traceSource && { traceSource }),
      ...(entry.rootCauses !== undefined && { rootCauses: jsonValue(entry.rootCauses) }),
      ...(entry.rootCauseMeta !== undefined && { rootCauseMeta: jsonValue(entry.rootCauseMeta) }),
      expectedOutput,
      evaluationFocus: text(entry.evaluationFocus, 10_000, code, '评测关注点'),
      trajectory,
      tags: tags(entry.tags, code), values: turns ? { ...values, turns: turns.map(turn => ({ ...turn })) } : values,
    };
  });
}

async function document(context: WorkspaceContext, value: unknown, options: DatasetServiceOptions): Promise<DatasetDocument> {
  const code = 'DATASET_INVALID_DOCUMENT';
  const data = record(value, code, '评测集必须是 JSON 对象。');
  supportedFields(data, ['name', 'description', 'targetAgent', 'targetSkill', 'tags', 'datasetKind', 'fields', 'cases'], code, '评测集');
  const datasetKind = data.datasetKind ?? 'ideal_output';
  if (datasetKind !== 'ideal_output' && datasetKind !== 'trajectory' && datasetKind !== 'reliability') {
    invalid('DATASET_KIND_UNSUPPORTED', '此入口支持理想输出、轨迹和可靠性评测集。');
  }
  const customFields = fields(data.fields);
  const entries = array(data.cases, datasetKind === 'reliability' ? 2000 : 100_000, 'DATASET_INVALID_CASE', 'Case');
  let faultCatalog: Map<string, BenchmarkFaultMode> | undefined;
  if (datasetKind === 'reliability' && entries.length) {
    const modes = await options.listFaultModes?.(context);
    if (!modes) throw datasetError('DATASET_FAULT_REGISTRY_UNAVAILABLE', 'unavailable', '故障模式目录暂时不可用。');
    faultCatalog = new Map(modes.map(mode => [mode.id, mode]));
  }
  return {
    name: text(data.name, 100, code, '评测集名称', true).trim(),
    description: text(data.description, 2000, code, '评测集描述').trim(),
    targetAgent: text(data.targetAgent, 128, code, '目标 Agent').trim(),
    targetSkill: text(data.targetSkill, 128, code, '目标 Skill').trim(),
    tags: tags(data.tags, code), datasetKind, fields: customFields, cases: cases(entries, customFields, faultCatalog),
  };
}

function checkId(id: string) {
  if (!validId.test(id)) throw datasetError('DATASET_INVALID_ID', 'invalid-input', '评测集编号格式错误。');
}

function checkRevision(revision: string) {
  if (!/^[1-9][0-9]{0,18}$/u.test(revision) || BigInt(revision) > 9223372036854775807n) {
    throw datasetError('DATASET_INVALID_REVISION', 'invalid-input', '评测集版本格式错误。');
  }
}

export async function prepareDatasetWrite(context: WorkspaceContext, id: string, value: unknown, operationKey: string, options: DatasetServiceOptions): Promise<DatasetWrite> {
  if (typeof operationKey !== 'string' || !/^[!-~]{1,128}$/u.test(operationKey)) {
    throw datasetError('DATASET_INVALID_OPERATION_KEY', 'invalid-input', '请求须提供有效的 Idempotency-Key。');
  }
  const normalized = await document(context, value, options);
  const digest = 'sha256:' + createHash('sha256').update(serializeDatasetDocument(normalized, options.maxDocumentBytes)).digest('hex');
  return { id, document: normalized, digest, operationKey, timestamp: new Date().toISOString() };
}

export function createDatasetService(storage: DatasetPersistence, options: DatasetServiceOptions = {}): DatasetService & DatasetDraftService {
  function getDrafts() {
    if (!storage.drafts) throw datasetError('DATASET_DRAFT_UNAVAILABLE', 'unavailable', '评测集草稿存储不可用。');
    return storage.drafts;
  }
  function checkDraftRevision(value: string, allowNew = false) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(value) || (!allowNew && value === '0')) {
      throw datasetError('DATASET_DRAFT_INVALID_REVISION', 'invalid-input', '草稿版本格式错误。');
    }
  }
  return {
    getDraft(context, id) {
      checkId(id);
      return getDrafts().get(context, id);
    },
    async saveDraft(context, id, baseRevision, expectedDraft, data, key) {
      checkId(id);
      checkRevision(baseRevision);
      checkDraftRevision(expectedDraft, true);
      checkDraftRevision(key);
      const base = await storage.get(context, id, baseRevision);
      let content = data;
      if (base?.generationSource === 'trace' && Array.isArray(data?.cases)) {
        const normalize = (value: unknown) => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').normalize('NFC') : value;
        content = { ...data, cases: data.cases.map(row => {
          if (!row || typeof row !== 'object') return row;
          const turns = row.values?.turns;
          const values = Array.isArray(turns) ? { ...row.values, turns: turns.map(turn => turn && typeof turn === 'object'
            ? { ...turn, input: normalize(turn.input), expectedOutput: normalize(turn.expectedOutput) } : turn) } : row.values;
          return { ...row, input: normalize(row.input), expectedOutput: normalize(row.expectedOutput), values };
        }) };
      }
      return getDrafts().save(context, await prepareDatasetWrite(context, id, content, key, options), baseRevision, expectedDraft);
    },
    discardDraft(context, id, expectedDraft) {
      checkId(id);
      checkDraftRevision(expectedDraft);
      return getDrafts().discard(context, id, expectedDraft);
    },
    publishDraft(context, id, expectedDraft, key) {
      checkId(id);
      checkDraftRevision(expectedDraft);
      checkDraftRevision(key);
      return getDrafts().publish(context, id, expectedDraft, key);
    },
    ...(storage.revisions && { revisions(context: WorkspaceContext, id: string) {
      checkId(id);
      return storage.revisions!(context, id);
    } }),
    async list(context, { cursor, limit, includeGeneration }) {
      if (cursor) checkId(cursor);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw datasetError('DATASET_INVALID_PAGE', 'invalid-input', '分页大小必须在 1 至 100 之间。');
      }
      const rows = await storage.list(context, cursor ?? '', limit + 1, includeGeneration);
      const items = rows.slice(0, limit);
      return { items, nextCursor: rows.length > limit ? items.at(-1)?.id : undefined };
    },
    async get(context, id, revision) {
      checkId(id);
      if (revision && validId.test(revision)) {
        const alias = await storage.resolveVersionAlias?.(context, id, revision);
        const saved = alias && await storage.get(context, alias.id, alias.revision);
        if (saved && saved.digest === alias.digest) return saved;
        throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集的历史版本。');
      }
      if (revision !== undefined) checkRevision(revision);
      const dataset = await storage.get(context, id, revision);
      if (!dataset) throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集或版本。');
      return dataset;
    },
    async create(context, data, key) {
      return storage.create(context, await prepareDatasetWrite(context, randomUUID(), data, key, options));
    },
    async replace(context, id, expectedRevision, data, key) {
      checkId(id);
      checkRevision(expectedRevision);
      return storage.replace(context, { ...await prepareDatasetWrite(context, id, data, key, options), expectedRevision });
    },
    async replaceGeneratedMetadata(context, id, expectedRevision, value, key) {
      checkId(id);
      checkRevision(expectedRevision);
      const metadata = validateDatasetMetadata(value);
      const base = await storage.get(context, id, expectedRevision);
      if (!base) {
        if (await storage.get(context, id)) {
          throw datasetError('DATASET_REVISION_CONFLICT', 'conflict', '评测集已更新，请重新加载后再编辑。');
        }
        throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集。');
      }
      if (base.generationSource !== 'trace') {
        throw datasetError('DATASET_METADATA_UNSUPPORTED', 'invalid-input', '此入口用于编辑由 Trace 生成的评测集。');
      }
      const { targetAgent, targetSkill, tags, datasetKind, fields, cases } = base;
      const document: DatasetDocument = { name: metadata.name, description: metadata.description ?? base.description, targetAgent,
        targetSkill, tags, datasetKind, fields, cases };
      const draft = await prepareDatasetWrite(context, id, document, key, options);
      return storage.replace(context, { ...draft, expectedRevision, generatedMetadata: true });
    },
    async remove(context, id, revision) {
      if (revision !== undefined) checkRevision(revision);
      checkId(id);
      if (!await storage.remove(context, id, revision)) throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集。');
    },
  };
}

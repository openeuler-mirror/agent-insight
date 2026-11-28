import { createHash, randomUUID } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type {
  DatasetCase, DatasetDocument, DatasetField, DatasetFieldType, DatasetService, DatasetSummary, DatasetValue, DatasetVersion,
} from '../dataset-service';

export interface DatasetWrite {
  id: string;
  digest: string;
  document: DatasetDocument;
  timestamp: string;
  operationKey: string;
}

export interface DatasetPersistence {
  list(context: WorkspaceContext, cursor: string, limit: number): Promise<readonly DatasetSummary[]>;
  get(context: WorkspaceContext, id: string, revision?: string): Promise<DatasetVersion | undefined>;
  create(context: WorkspaceContext, input: DatasetWrite): Promise<DatasetVersion>;
  replace(context: WorkspaceContext, input: DatasetWrite & { expectedRevision: string }): Promise<DatasetVersion>;
}

export const maxDatasetBytes = 2 * 1024 * 1024;
const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const fieldTypes = new Set<DatasetFieldType>(['text', 'number', 'boolean', 'json']);

export function datasetError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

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

function text(value: unknown, max: number, code: string, name: string, required = false): string {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.includes('\0') || value.length > max || (required && !value.trim())) {
    invalid(code, `${name} 格式错误，最多 ${max} 个字符。`);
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

function cases(value: unknown, customFields: readonly DatasetField[]): DatasetCase[] {
  const code = 'DATASET_INVALID_CASE';
  const keys = new Map(customFields.map(field => [field.key, field.type]));
  const seen = new Set<string>();
  return array(value, 2000, code, 'Case').map((item, index) => {
    const entry = record(item, code, 'Case 必须是对象。');
    supportedFields(entry, ['id', 'input', 'expectedOutput', 'evaluationFocus', 'tags', 'trajectory', 'values'], code, 'Case');
    const id = text(entry.id ?? `case-${index + 1}`, 120, code, 'Case 编号', true).trim();
    if (seen.has(id)) invalid(code, '同一评测集的 Case 编号必须唯一。');
    seen.add(id);
    const raw = record(entry.values ?? {}, code, 'Case 自定义值必须是对象。');
    const values = Object.fromEntries(Object.keys(raw).sort().map(key => {
      const kind = keys.get(key);
      const val = raw[key];
      if (!kind || (kind === 'text' && typeof val !== 'string') ||
        (kind === 'number' && typeof val !== 'number') || (kind === 'boolean' && typeof val !== 'boolean')) {
        invalid(code, 'Case 的自定义字段未定义或类型不匹配。');
      }
      return [key, jsonValue(val)];
    }));
    return {
      id, input: text(entry.input, 200_000, code, '输入', true),
      expectedOutput: text(entry.expectedOutput, 200_000, code, '参考输出'),
      evaluationFocus: text(entry.evaluationFocus, 10_000, code, '评测关注点'),
      trajectory: text(entry.trajectory, 200_000, code, '参考轨迹'),
      tags: tags(entry.tags, code), values,
    };
  });
}

function document(value: unknown): DatasetDocument {
  const code = 'DATASET_INVALID_DOCUMENT';
  const data = record(value, code, '评测集必须是 JSON 对象。');
  supportedFields(data, ['name', 'description', 'targetAgent', 'targetSkill', 'tags', 'datasetKind', 'fields', 'cases'], code, '评测集');
  const datasetKind = data.datasetKind ?? 'ideal_output';
  if (datasetKind !== 'ideal_output' && datasetKind !== 'trajectory') {
    invalid('DATASET_KIND_UNSUPPORTED', '此入口支持理想输出与轨迹评测集。');
  }
  const customFields = fields(data.fields);
  const normalized = {
    name: text(data.name, 100, code, '评测集名称', true).trim(),
    description: text(data.description, 2000, code, '评测集描述').trim(),
    targetAgent: text(data.targetAgent, 128, code, '目标 Agent').trim(),
    targetSkill: text(data.targetSkill, 128, code, '目标 Skill').trim(),
    tags: tags(data.tags, code), datasetKind, fields: customFields, cases: cases(data.cases, customFields),
  };
  if (Buffer.byteLength(JSON.stringify(normalized)) > maxDatasetBytes) {
    throw datasetError('DATASET_PAYLOAD_TOO_LARGE', 'payload-too-large', '评测集超过大小限制。');
  }
  return normalized as DatasetDocument;
}

function checkId(id: string) {
  if (!validId.test(id)) throw datasetError('DATASET_INVALID_ID', 'invalid-input', '评测集编号格式错误。');
}

function checkRevision(revision: string) {
  if (!/^[1-9][0-9]{0,18}$/u.test(revision) || BigInt(revision) > 9223372036854775807n) {
    throw datasetError('DATASET_INVALID_REVISION', 'invalid-input', '评测集版本格式错误。');
  }
}

function prepare(id: string, value: unknown, operationKey: string): DatasetWrite {
  if (typeof operationKey !== 'string' || !/^[!-~]{1,128}$/u.test(operationKey)) {
    throw datasetError('DATASET_INVALID_OPERATION_KEY', 'invalid-input', '请求须提供有效的 Idempotency-Key。');
  }
  const normalized = document(value);
  const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  return { id, document: normalized, digest, operationKey, timestamp: new Date().toISOString() };
}

export function createDatasetService(storage: DatasetPersistence): DatasetService {
  return {
    async list(context, { cursor, limit }) {
      if (cursor) checkId(cursor);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw datasetError('DATASET_INVALID_PAGE', 'invalid-input', '分页大小必须在 1 至 100 之间。');
      }
      const rows = await storage.list(context, cursor ?? '', limit + 1);
      const items = rows.slice(0, limit);
      return { items, nextCursor: rows.length > limit ? items.at(-1)?.id : undefined };
    },
    async get(context, id, revision) {
      checkId(id);
      if (revision !== undefined) checkRevision(revision);
      const dataset = await storage.get(context, id, revision);
      if (!dataset) throw datasetError('DATASET_NOT_FOUND', 'not-found', '找不到该评测集或版本。');
      return dataset;
    },
    async create(context, data, key) {
      return storage.create(context, prepare(randomUUID(), data, key));
    },
    async replace(context, id, expectedRevision, data, key) {
      checkId(id);
      checkRevision(expectedRevision);
      return storage.replace(context, { ...prepare(id, data, key), expectedRevision });
    },
  };
}

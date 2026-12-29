import { datasetError } from './dataset-input';
import type { DatasetDraft, DatasetValue } from '../interfaces/dataset-service';

const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const only = (value: Record<string, unknown>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));
const text = (value: unknown, limit: number, required = false): value is string =>
  typeof value === 'string' && !value.includes('\0') && value.length <= limit && (!required || !!value.trim());

interface ConversationTurn {
  id: string;
  input: string;
  expectedOutput: string;
  expectation?: Record<string, DatasetValue>;
}

function validExpectation(value: unknown): value is Record<string, DatasetValue> {
  if (!object(value) || !only(value, ['outputMatch', 'contains', 'pattern', 'expectedSkill', 'state', 'requiredTools',
    'forbiddenTools', 'toolOrder', 'fields', 'blocking'])) return false;
  for (const [key, limit] of Object.entries({ contains: 20000, pattern: 2000, expectedSkill: 200, state: 200 })) {
    if (value[key] !== undefined && !text(value[key], limit)) return false;
  }
  if (value.outputMatch !== undefined && (value.outputMatch !== 'exact' && value.outputMatch !== 'contains' ||
      value.contains !== undefined || value.pattern || value.state || (value.toolOrder as unknown[] | undefined)?.length ||
      (value.fields as unknown[] | undefined)?.length)) return false;
  if (value.blocking !== undefined && typeof value.blocking !== 'boolean') return false;
  if (value.pattern) {
    try { new RegExp(value.pattern as string); } catch { return false; }
  }
  for (const key of ['forbiddenTools', 'toolOrder']) {
    const tools = value[key];
    if (tools !== undefined && (!Array.isArray(tools) || tools.length > 30 || tools.some(tool => !text(tool, 200, true)))) return false;
  }
  if (value.requiredTools !== undefined) {
    if (!Array.isArray(value.requiredTools) || value.requiredTools.length > 30 || value.requiredTools.some(tool =>
      !object(tool) || !only(tool, ['name', 'arguments']) || !text(tool.name, 200, true) ||
      (tool.arguments !== undefined && !object(tool.arguments)) ||
      (value.forbiddenTools as string[] | undefined)?.includes(tool.name))) return false;
  }
  if (value.fields !== undefined && (!Array.isArray(value.fields) || value.fields.length > 50 || value.fields.some(field =>
    !object(field) || !only(field, ['path', 'type', 'required', 'equals', 'min', 'max', 'enum']) || !text(field.path, 200, true) ||
    (field.type !== undefined && (typeof field.type !== 'string' ||
      !['string', 'number', 'boolean', 'array', 'object'].includes(field.type))) ||
    (field.required !== undefined && typeof field.required !== 'boolean') ||
    (field.min !== undefined && typeof field.min !== 'number') ||
    (field.max !== undefined && typeof field.max !== 'number') ||
    (field.enum !== undefined && (!Array.isArray(field.enum) || field.enum.length > 100))))) return false;
  return true;
}

export function conversationTurns(value: unknown, invalid: (field: string) => never, min = 1): ConversationTurn[] {
  if (!Array.isArray(value) || value.length < min || value.length > 20) invalid('turns');
  const ids = new Set<string>();
  return value.map((entry: unknown, index) => {
    const field = 'turns[' + (index + 1) + ']';
    if (!object(entry) || !only(entry, ['id', 'input', 'expectedOutput', 'expectation'])) invalid(field);
    const id = entry.id ?? 'turn-' + (index + 1);
    if (!text(id, 100, true) || ids.has(id)) invalid(field + '.id');
    if (!text(entry.input, 20000, true)) invalid(field + '.input');
    if (entry.expectedOutput !== undefined && !text(entry.expectedOutput, 20000)) invalid(field + '.expectedOutput');
    if (entry.expectation !== undefined && !validExpectation(entry.expectation)) invalid(field + '.expectation');
    ids.add(id);
    return { id, input: entry.input, expectedOutput: (entry.expectedOutput as string | undefined) ?? '',
      ...(entry.expectation !== undefined && { expectation: entry.expectation as Record<string, DatasetValue> }) };
  });
}

export function parseDatasetJsonl(source: string): DatasetDraft {
  let header: Pick<DatasetDraft, 'name' | 'description' | 'tags'> | undefined;
  const cases: NonNullable<DatasetDraft['cases']>[number][] = [];
  const ids = new Set<string>();
  for (const [index, line] of source.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const invalid: (field: string) => never = field => {
      throw datasetError('DATASET_JSONL_INVALID', 'invalid-content', `JSONL 第 ${index + 1} 行（${field}）格式错误。`);
    };
    let row: unknown;
    try { row = JSON.parse(line); } catch { invalid('JSON'); }
    if (!object(row)) invalid('JSON');
    if (!header) {
      if (!only(row, ['type', 'schemaVersion', 'name', 'description', 'tags']) || row.type !== 'dataset' || row.schemaVersion !== 1) invalid('type');
      if (!text(row.name, 50, true)) invalid('name');
      if (row.description !== undefined && !text(row.description, 200)) invalid('description');
      if (row.tags !== undefined && (!Array.isArray(row.tags) || row.tags.length > 40 || row.tags.some(tag => !text(tag, 80, true)))) invalid('tags');
      header = { name: row.name.trim(), description: (row.description as string | undefined)?.trim(), tags: row.tags as string[] | undefined };
      continue;
    }
    if (!only(row, ['type', 'id', 'turns']) || row.type !== 'case') invalid('type');
    const id = row.id ?? 'case-' + (cases.length + 1);
    if (!text(id, 120, true) || ids.has(id.trim())) invalid('id');
    const turns = conversationTurns(row.turns, invalid, 2);
    ids.add(id.trim());
    cases.push({ id: id.trim(), input: turns[0].input, expectedOutput: turns[turns.length - 1].expectedOutput,
      values: { turns: turns.map(turn => ({ ...turn })) } });
  }
  if (!header || !cases.length) throw datasetError('DATASET_JSONL_INVALID', 'invalid-content', 'JSONL 必须包含数据集头和至少一条多轮 Case。');
  return { ...header, fields: [{ key: 'turns', label: 'Turns', type: 'json' }], cases };
}

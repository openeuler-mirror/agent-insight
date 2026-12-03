import type { DatasetDraft, DatasetVersion } from './api/evaluation';
import { createUiError } from '../i18n/client-message';

export type DatasetCase = DatasetVersion['cases'][number];
export type DatasetField = DatasetVersion['fields'][number];

const inputKeys = ['input', 'question', 'prompt', '用户输入', '输入', 'query'];
const outputKeys = ['expected_output', 'expectedOutput', 'reference_output', 'output', 'answer', 'expected', '参考答案', '预期输出'];
const traceKeys = ['trajectory', 'trace', 'agent_trace', '轨迹'];

export function newDatasetCase(): DatasetCase {
  return { id: crypto.randomUUID(), input: '', expectedOutput: '', evaluationFocus: '', trajectory: '', tags: [], values: {} };
}

function valueText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  return value === undefined || value === null ? '' : JSON.stringify(value);
}

function firstText(row: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = valueText(row[key]);
    if (value) return value;
  }
  return '';
}

function csvRows(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closedQuote = false;
  const invalidQuote = () => createUiError('evaluation.datasetParity.csvInvalidQuote', 'WEB_DATASET_CSV_QUOTE');
  function finishRow() {
    if (row.length || cell.trim() || closedQuote) rows.push([...row, cell.trim()]);
    row = [];
    cell = '';
    closedQuote = false;
  }
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else cell += char;
    } else if (char === ',') {
      row.push(cell.trim());
      cell = '';
      closedQuote = false;
    } else if (char === '\n' || char === '\r') {
      finishRow();
      if (char === '\r' && source[i + 1] === '\n') i++;
    } else if (char === '"') {
      if (cell.trim() || closedQuote) throw invalidQuote();
      cell = '';
      quoted = true;
    } else if (closedQuote) {
      if (char.trim()) throw invalidQuote();
    } else cell += char;
  }
  if (quoted) throw createUiError('evaluation.datasetParity.csvUnclosedQuote', 'WEB_DATASET_CSV_UNCLOSED_QUOTE');
  finishRow();
  return rows;
}

function parseCsv(source: string): Record<string, unknown>[] {
  const rows = csvRows(source);
  if (!rows.length) return [];
  const headers = rows[0].map(cell => {
    const lower = cell.toLowerCase();
    if (inputKeys.some(key => key.toLowerCase() === lower) || /问题|输入|prompt|question|query/.test(lower)) return 'input';
    if (outputKeys.some(key => key.toLowerCase() === lower) || /expected_output|expectedoutput|reference_output|预期|输出|answer|参考答案/.test(lower)) return 'output';
    if (traceKeys.some(key => key.toLowerCase() === lower) || /trajectory|trace|轨迹/.test(lower)) return 'trace';
    return undefined;
  });
  const hasHeader = headers.some(Boolean);
  const [input, output, trace] = hasHeader ? [headers.indexOf('input'), headers.indexOf('output'), headers.indexOf('trace')] : [0, 1, 2];
  if (hasHeader && (input === -1 || output === -1)) {
    throw createUiError('evaluation.datasetParity.csvMissingHeaders', 'WEB_DATASET_CSV_HEADERS');
  }
  if (!hasHeader && headers.length < 2) {
    throw createUiError('evaluation.datasetParity.csvMissingColumns', 'WEB_DATASET_CSV_COLUMNS');
  }
  return (hasHeader ? rows.slice(1) : rows).map(row => ({ input: row[input], expectedOutput: row[output], trajectory: row[trace] }));
}

export function parseDatasetCases(raw: string, filename = ''): { cases: DatasetCase[]; skipped: number } {
  const source = raw.replace(/^\uFEFF/, '').trim();
  const csv = filename.toLowerCase().endsWith('.csv') || (!/\.json$/i.test(filename) && !/^[\[{]/.test(source));
  let rows: unknown[];
  if (csv) {
    rows = source ? parseCsv(source) : [];
  } else {
    const parsed: unknown = JSON.parse(source);
    rows = Array.isArray(parsed) ? parsed : [parsed];
  }
  const cases = rows.flatMap(candidate => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return [];
    const row = candidate as Record<string, unknown>;
    const input = firstText(row, inputKeys);
    const expectedOutput = firstText(row, outputKeys);
    if (!input && (!csv || !expectedOutput)) return [];
    const values: Record<string, unknown> = row.values && typeof row.values === 'object' && !Array.isArray(row.values)
      ? { ...row.values as Record<string, unknown> } : {};
    for (const key of ['available_tools', 'available_skills', 'fault_injection_type', 'submode']) {
      if (Object.hasOwn(row, key)) values[key] = row[key];
    }
    return [{
      ...newDatasetCase(), input, expectedOutput, trajectory: firstText(row, traceKeys),
      evaluationFocus: firstText(row, ['evaluationFocus', 'evaluation_focus']),
      tags: Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === 'string' && Boolean(tag.trim())) : [],
      values,
    }];
  });
  return { cases, skipped: rows.length - cases.length };
}

export function uploadedDatasetFields(cases: readonly DatasetCase[], existing: readonly DatasetField[] = []): DatasetField[] {
  const all = new Map(existing.map(field => [field.key, field]));
  for (const entry of cases) {
    for (const key of Object.keys(entry.values)) {
      if (!all.has(key) && /^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(key) && key !== 'fault_injection_type' && key !== 'submode') {
        all.set(key, { key, label: key, type: 'json' });
      }
    }
  }
  return [...all.values()];
}

export function editableDataset(dataset: DatasetVersion): DatasetDraft {
  return {
    name: dataset.name, description: dataset.description, targetAgent: dataset.targetAgent, targetSkill: dataset.targetSkill,
    tags: dataset.tags, datasetKind: dataset.datasetKind === 'benchmark' ? undefined : dataset.datasetKind,
    fields: dataset.fields, cases: dataset.cases.map(({ id, input, expectedOutput, evaluationFocus, tags, trajectory, values }) =>
      ({ id, input, expectedOutput, evaluationFocus, tags, trajectory, values })),
  };
}

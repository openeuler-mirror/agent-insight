import type { DatasetDraft, DatasetVersion } from '../../api/modules/evaluation/evaluation';
import type { FaultMode } from '../../api/modules/evaluation/benchmark';
import { createUiError } from '../../../i18n/client-message';
import { requestUuid } from '../../shared/client/request-uuid';

export function datasetDetailHref(id: string, options: { revision?: string; caseId?: string; fromExperiment?: boolean } = {}): string {
  const query = new URLSearchParams();
  if (options.revision) query.set('revision', options.revision);
  if (options.caseId) query.set('case', options.caseId);
  if (options.fromExperiment) query.set('from', 'experiment');
  const path = '/dataset/' + encodeURIComponent(id);
  return query.size ? path + '?' + query : path;
}

export type DatasetCase = DatasetVersion['cases'][number];
export type DatasetField = DatasetVersion['fields'][number];

export function datasetCaseTrajectory(row: DatasetCase): string {
  const value = row.trajectory || row.values.trajectory || row.values.trace;
  return typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value);
}

interface ConversationPreviewTurn {
  id: string;
  input: string;
  expectedOutput: string;
  expectation: Record<string, unknown>;
}

export function readConversationPreview(value: unknown): ConversationPreviewTurn[] | undefined {
  if (!Array.isArray(value) || !value.length || value.length > 20) return;
  const turns: ConversationPreviewTurn[] = [];
  const ids = new Set<string>();
  for (const [index, entry] of value.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const { id = 'turn-' + (index + 1), input, expectedOutput = '', expectation = {} } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || !id.trim() || ids.has(id) || typeof input !== 'string' || !input.trim() ||
      typeof expectedOutput !== 'string' || !expectation || typeof expectation !== 'object' || Array.isArray(expectation)) return;
    ids.add(id);
    turns.push({ id, input, expectedOutput, expectation: expectation as Record<string, unknown> });
  }
  return turns;
}

export function truncateCasePreview(input: string, max: number): string {
  const text = input.replace(/\s+/g, ' ').trim();
  if (!text) return '—';
  return text.length > max ? text.slice(0, max) + '…' : text;
}

export function reliabilityCaseFaultLabel(
  values: Record<string, unknown> | undefined, faultModes: readonly FaultMode[] | undefined, locale: string,
): string {
  const text = (key: string) => {
    const value = values?.[key];
    return typeof value === 'string' ? value.trim() : '';
  };
  const faultId = text('fault_injection_type');
  const fault = faultModes?.find(item => item.id === faultId);
  const submodeId = text('submode');
  const faultName = locale === 'en' ? fault?.nameEn || fault?.name : fault?.name;
  return [
    text('fault_label') || faultName || faultId,
    text('submode_label') || fault?.submodes.find(item => item.id === submodeId)?.name || submodeId,
    text('injection_method_label') || fault?.injectionMethodLabel,
  ].filter(Boolean).join(' · ');
}

export function evaluatorCatalogFieldKeyFromLabel(label: string): 'available_tools' | 'available_skills' | undefined {
  const normalized = label.trim().toLowerCase().replace(/[\s_-]/gu, '');
  if (['availabletools', '可用tool', '可用工具'].includes(normalized)) return 'available_tools';
  if (['availableskills', '可用skill', '可用技能'].includes(normalized)) return 'available_skills';
}

const inputKeys = ['input', 'question', 'prompt', '用户输入', '输入', 'query'];
const outputKeys = ['expected_output', 'expectedOutput', 'reference_output', 'output', 'answer', 'expected', '参考答案', '预期输出'];
const traceKeys = ['trajectory', 'trace', 'agent_trace', '轨迹'];

export function meaningfulCaseValue(value: unknown): boolean {
  if (typeof value === 'string') return Boolean(value.trim());
  if (Array.isArray(value)) return value.length > 0;
  return value !== null && value !== undefined && (typeof value !== 'object' || Object.keys(value).length > 0);
}

export function newDatasetCase(): DatasetCase {
  return { id: requestUuid(), input: '', expectedOutput: '', evaluationFocus: '', trajectory: '', tags: [], values: {} };
}

function valueText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  return value === undefined || value === null ? '' : JSON.stringify(value);
}

function firstText(row: Record<string, unknown>, keys: string[], structured = false): string {
  for (const key of keys) {
    if (!structured && typeof row[key] === 'object') continue;
    const value = valueText(row[key]);
    if (value) return value;
  }
  return '';
}

export function csvRows(source: string, strict = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let closedQuote = false;
  const invalidQuote = () => createUiError('evaluation.datasetParity.csvInvalidQuote', 'WEB_DATASET_CSV_QUOTE');
  const fieldText = () => strict ? cell : cell.trim();
  function finishRow() {
    if (row.length || fieldText() || closedQuote) rows.push([...row, fieldText()]);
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
      row.push(fieldText());
      cell = '';
      closedQuote = false;
    } else if (char === '\n' || char === '\r') {
      finishRow();
      if (char === '\r' && source[i + 1] === '\n') i++;
    } else if (char === '"') {
      if (fieldText() || closedQuote) throw invalidQuote();
      cell = '';
      quoted = true;
    } else if (closedQuote) {
      if (strict || char.trim()) throw invalidQuote();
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

// Trace-generated datasets accept exactly the two columns in the master import contract.
export function parseGeneratedDatasetCases(raw: string): { cases: DatasetCase[]; skipped: number } {
  const content = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const invalid = () => createUiError('evaluation.datasetParity.generatedImportColumns', 'WEB_DATASET_GENERATED_COLUMNS');
  let rows: unknown[];
  if (/^\s*[\[{]/.test(content)) {
    const parsed: unknown = JSON.parse(content);
    rows = Array.isArray(parsed) ? parsed : [parsed];
  } else {
    const [header, ...data] = csvRows(content, true).filter(row => row.some(value => value !== ''));
    if (header?.length !== 2 || !header.includes('input') || !header.includes('reference_output')) throw invalid();
    rows = data.map(row => {
      if (row.length !== 2) throw invalid();
      return Object.fromEntries(header.map((key, index) => [key, row[index]]));
    });
  }
  const cases = rows.map(row => {
    if (!row || typeof row !== 'object' || !('input' in row) || !('reference_output' in row) || Object.keys(row).length !== 2 ||
      typeof row.input !== 'string' || !row.input.trim() || typeof row.reference_output !== 'string' || !row.reference_output.trim()) throw invalid();
    return { ...newDatasetCase(), input: row.input.replace(/\r\n?/g, '\n').normalize('NFC'),
      expectedOutput: row.reference_output.replace(/\r\n?/g, '\n').normalize('NFC') };
  });
  return { cases, skipped: 0 };
}

export function parseDatasetCases(raw: string, filename = '', kind?: 'ideal_output' | 'trajectory' | 'reliability'): { cases: DatasetCase[]; skipped: number } {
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
    const values: Record<string, unknown> = row.values && typeof row.values === 'object' && !Array.isArray(row.values)
      ? { ...row.values as Record<string, unknown> } : {};
    for (const key of ['available_tools', 'available_skills', 'fault_injection_type', 'submode']) {
      if (Object.hasOwn(row, key)) values[key] = row[key];
    }
    if (kind === 'reliability') {
      const input = firstText(row, inputKeys, true);
      const expectedOutput = firstText(row, outputKeys, true);
      if (!input && (!csv || !expectedOutput)) return [];
      return [{ ...newDatasetCase(), input, expectedOutput, values, trajectory: firstText(row, traceKeys, true),
        evaluationFocus: firstText(row, ['evaluationFocus', 'evaluation_focus'], true),
        tags: Array.isArray(row.tags) ? row.tags.filter((tag): tag is string => typeof tag === 'string' && Boolean(tag.trim())) : [] }];
    }
    if (Object.hasOwn(row, 'turns')) values.turns = row.turns;
    const turns = readConversationPreview(values.turns);
    const input = turns?.[0].input ?? (firstText(row, inputKeys) || firstText(values, ['input']));
    const expectedOutput = turns?.at(-1)?.expectedOutput ?? (firstText(row, outputKeys) || firstText(values, ['reference_output']));
    const trajectory = kind === 'ideal_output' ? '' : firstText(row, traceKeys, true) || firstText(values, traceKeys, true);
    if (!input && !expectedOutput && !trajectory && !Object.values(values).some(meaningfulCaseValue)) return [];
    return [{
      ...newDatasetCase(), input, expectedOutput, trajectory,
      ...(row.rootCauses !== undefined && { rootCauses: row.rootCauses }),
      ...(row.rootCauseMeta !== undefined && { rootCauseMeta: row.rootCauseMeta }),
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
    fields: dataset.fields, cases: dataset.cases.map(({ id, input, expectedOutput, evaluationFocus, tags, trajectory, values, traceSource, rootCauses, rootCauseMeta }) =>
      ({ id, input, expectedOutput, evaluationFocus, tags, trajectory, values, ...(traceSource && { traceSource }),
        ...(rootCauses !== undefined && { rootCauses }), ...(rootCauseMeta !== undefined && { rootCauseMeta }) })),
  };
}

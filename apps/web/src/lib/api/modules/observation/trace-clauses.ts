import { createUiError } from '../../../../i18n/client-message';
type FilterType = 'text' | 'number' | 'time' | 'boolean' | 'options' | 'array';

export const traceColumns: readonly [string, string, FilterType, boolean?][] = [
  ['query', 'web.labels.traceColumn.query', 'text', true], ['finalResult', 'web.labels.traceColumn.finalResult', 'text', true],
  ['agentName', 'web.labels.traceColumn.agentName', 'text', true], ['subagentName', 'web.labels.traceColumn.subagentName', 'text', true],
  ['model', 'web.labels.traceColumn.model', 'text', true], ['label', 'web.labels.traceColumn.label', 'text', true], ['framework', 'web.labels.traceColumn.framework', 'options', true],
  ['sourceKind', 'web.labels.traceColumn.sourceKind', 'options', true], ['subagentType', 'web.labels.traceColumn.subagentType', 'options', true],
  ['latency', 'web.labels.traceColumn.latency', 'number', true], ['tokens', 'web.labels.traceColumn.tokens', 'number', true],
  ['inputTokens', 'web.labels.traceColumn.inputTokens', 'number', true], ['outputTokens', 'web.labels.traceColumn.outputTokens', 'number', true],
  ['cost', 'web.labels.traceColumn.cost', 'number', true], ['toolCallCount', 'web.labels.traceColumn.toolCallCount', 'number', true],
  ['toolCallErrorCount', 'web.labels.traceColumn.toolCallErrorCount', 'number', true], ['answerScore', 'web.labels.traceColumn.answerScore', 'number', true],
  ['skillScore', 'web.labels.traceColumn.skillScore', 'number', true], ['skillTriggerRate', 'web.labels.traceColumn.skillTriggerRate', 'number', true],
  ['timestamp', 'web.labels.traceColumn.timestamp', 'time'], ['isAnswerCorrect', 'web.labels.traceColumn.isAnswerCorrect', 'boolean', true],
  ['isSubagent', 'web.labels.traceColumn.isSubagent', 'boolean'], ['agents', 'web.labels.traceColumn.agents', 'array'],
  ['skill', 'web.labels.traceColumn.skill', 'array'], ['status', 'web.labels.traceColumn.status', 'options'], ['ownership', 'web.labels.traceColumn.ownership', 'options'],
];

const allowed: Record<FilterType, string[]> = {
  text: ['=', 'contains', 'does not contain', 'starts with', 'ends with'],
  number: ['=', '>', '<', '>=', '<='],
  time: ['>', '<', '>=', '<='],
  boolean: ['='],
  options: ['any of', 'none of'],
  array: ['any of', 'none of', 'all of'],
};
export const operatorsForTraceColumn = (type: FilterType, nullable?: boolean) =>
  nullable ? [...allowed[type], 'is null', 'is not null'] : allowed[type];

type Value = string | number | boolean | string[];
export interface TraceClause { column: string; operator: string; value?: Value }
export interface TraceClauseDraft { column: string; operator: string; value: string | string[] }

function badFilter(): never {
  throw createUiError("web.errors.traceClauses.traceAdvancedFilter", "WEB_TRACE_ADVANCED_FILTER");
}

export function traceClauseFromDraft({ column, operator, value }: TraceClauseDraft): TraceClause {
  const field = traceColumns.find(item => item[0] === column);
  if (!field || !operatorsForTraceColumn(field[2], field[3]).includes(operator)) return badFilter();
  const clause = { column, operator };
  if (operator === 'is null' || operator === 'is not null') return clause;
  if (field[2] === 'options' || field[2] === 'array') {
    const candidates = typeof value === 'string' ? value.split(',').map(item => item.trim()) : value;
    const values = candidates.filter(item => item.trim());
    if (!values.length) return badFilter();
    return { ...clause, value: [...new Set(values)] };
  }
  if (typeof value !== 'string') return badFilter();
  const text = value.trim();
  if (!text) return badFilter();
  switch (field[2]) {
    case 'number': return Number.isFinite(Number(text)) ? { ...clause, value: Number(text) } : badFilter();
    case 'time': return Number.isFinite(Date.parse(text)) ? { ...clause, value: new Date(text).toISOString() } : badFilter();
    case 'boolean': return text === 'true' || text === 'false' ? { ...clause, value: text === 'true' } : badFilter();
    default: return { ...clause, value: text };
  }
}

export function parseTraceClauses(raw: string): TraceClause[] {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return badFilter(); }
  if (!Array.isArray(data)) return badFilter();
  return data.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return badFilter();
    const clause = row as Partial<TraceClause>;
    if (typeof clause.column !== 'string' || typeof clause.operator !== 'string') return badFilter();
    if (Array.isArray(clause.value) && !clause.value.every(value => typeof value === 'string')) return badFilter();
    const checked = traceClauseFromDraft({
      column: clause.column, operator: clause.operator,
      value: Array.isArray(clause.value) ? clause.value : String(clause.value ?? ''),
    });
    if (checked.value !== undefined && typeof checked.value !== typeof clause.value) return badFilter();
    return checked;
  });
}

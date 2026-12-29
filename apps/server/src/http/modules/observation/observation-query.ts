import type { ObservedExecutionQuery, TraceSearchClause } from '../../../../../../packages/core/observation/interfaces/observation-browser-service';
import { observationQueryInvalid } from '../../../../../../packages/core/observation/validation/observation-errors';

const clauseTypes = {
  query: 'text', finalResult: 'text', agentName: 'text', subagentName: 'text', model: 'text', label: 'text',
  framework: 'options', sourceKind: 'options', subagentType: 'options', latency: 'number', tokens: 'number',
  inputTokens: 'number', outputTokens: 'number', cost: 'number', toolCallCount: 'number', toolCallErrorCount: 'number',
  answerScore: 'number', skillScore: 'number', skillTriggerRate: 'number', timestamp: 'date',
  isAnswerCorrect: 'boolean', isSubagent: 'boolean', agents: 'array', skill: 'array', status: 'options', ownership: 'options',
} as const;
const operators = {
  text: ['=', 'contains', 'does not contain', 'starts with', 'ends with'],
  number: ['=', '>', '<', '>=', '<='],
  date: ['>', '<', '>=', '<='],
  boolean: ['='],
  options: ['any of', 'none of'],
  array: ['any of', 'none of', 'all of'],
};
const nullable = new Set(Object.keys(clauseTypes).filter(key => !['timestamp', 'isSubagent', 'agents', 'skill', 'status', 'ownership'].includes(key)));

export function readOption<T extends string>(value: string | null, values: readonly T[]): T | undefined {
  if (value === null) return undefined;
  const match = values.find(option => option === value);
  if (match === undefined) throw observationQueryInvalid();
  return match;
}

export function readDate(value: string | null): number | undefined {
  if (value === null) return undefined;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw observationQueryInvalid();
  return time;
}

function clausesOf(value: string | null): TraceSearchClause[] | undefined {
  if (value === null) return undefined;
  let values: unknown;
  try { values = JSON.parse(value) as unknown; } catch { throw observationQueryInvalid(); }
  if (!Array.isArray(values)) throw observationQueryInvalid();
  return values.map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw observationQueryInvalid();
    const { column, operator, value: operand } = value as Record<string, unknown>;
    if (typeof column !== 'string' || !Object.hasOwn(clauseTypes, column) || typeof operator !== 'string') throw observationQueryInvalid();
    if (nullable.has(column) && (operator === 'is null' || operator === 'is not null')) {
      if (operand !== undefined) throw observationQueryInvalid();
      return { column, operator };
    }
    const type = clauseTypes[column as keyof typeof clauseTypes];
    if (!operators[type].includes(operator)) throw observationQueryInvalid();
    if (type === 'text' || type === 'date') {
      if (typeof operand !== 'string' || !operand || (type === 'date' && readDate(operand) === undefined)) throw observationQueryInvalid();
      return { column, operator, value: operand };
    }
    if (type === 'number' && typeof operand === 'number' && Number.isFinite(operand)) return { column, operator, value: operand };
    if (type === 'boolean' && typeof operand === 'boolean') return { column, operator, value: operand };
    if ((type === 'options' || type === 'array') && Array.isArray(operand) && operand.length &&
        operand.every(value => typeof value === 'string' && value.trim())) return { column, operator, value: operand };
    throw observationQueryInvalid();
  });
}

const textKeys = ['executionId', 'taskId', 'traceId', 'query', 'framework', 'agentName', 'sourceKind', 'traceUser', 'traceHost', 'model', 'skill', 'cursor'] as const;
export function parseObservedExecutionQuery(params: URLSearchParams): ObservedExecutionQuery {
  const text = Object.fromEntries(textKeys.map(key => [key, params.get(key) ?? undefined])) as Partial<Record<typeof textKeys[number], string>>;
  const timeFrom = readDate(params.get('timeFrom'));
  const timeTo = readDate(params.get('timeTo'));
  const limit = Number(params.get('limit') ?? '50');
  const pageText = params.get('page');
  const page = pageText === null ? undefined : Number(pageText);
  if (page !== undefined && (!/^[1-9]\d*$/.test(pageText!) || !Number.isSafeInteger(page * limit) || text.cursor)) {
    throw observationQueryInvalid();
  }
  const names = params.getAll('agentNames');
  const harnesses = params.getAll('agentHarnesses');
  if (names.length > 8 || harnesses.length > 8 || names.some(name => !name || name.length > 128 || /[\x00-\x1f\x7f]/.test(name)) ||
      harnesses.some(name => !name || name.length > 128 || /[\x00-\x1f\x7f]/.test(name))) throw observationQueryInvalid();
  const ok = readOption(params.get('ok'), ['true', 'false']);
  if (Object.values(text).some(value => value === '') || [text.executionId, text.taskId, text.traceId].filter(Boolean).length > 1 ||
      (timeFrom !== undefined && timeTo !== undefined && timeFrom >= timeTo) || !Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw observationQueryInvalid();
  }
  return {
    ...text, timeFrom, timeTo, limit, page,
    ...(names.length && { agentNames: names }), ...(harnesses.length && { agentHarnesses: harnesses }),
    tagIds: params.get('tagIds')?.split(',').filter(Boolean),
    scope: readOption(params.get('scope'), ['main', 'subagent', 'all']),
    ownership: readOption(params.get('ownership'), ['user', 'system']),
    status: readOption(params.get('status'), ['running', 'success', 'failed', 'interrupted', 'timed_out', 'evaluating', 'passed', 'unscored']),
    anomaly: readOption(params.get('anomaly'), ['abnormal', 'detecting', 'normal']),
    sort: readOption(params.get('sort'), ['agent', 'status', 'tokens', 'timestamp']),
    dir: readOption(params.get('dir'), ['asc', 'desc']),
    view: readOption(params.get('view'), ['experiment']),
    fields: readOption(params.get('fields'), ['light']),
    filters: clausesOf(params.get('filters')),
    ok: ok === undefined ? undefined : ok === 'true',
  };
}

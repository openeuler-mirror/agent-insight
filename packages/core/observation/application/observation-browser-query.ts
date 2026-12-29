import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { Page } from '../../foundation/common/shared-interfaces/pagination';
import type { ExecutionSelector, ObservedExecution, ObservedExecutionQuery, TraceFacetColumn, TraceFacetValue, TraceListStatistics, TraceSearchClause } from '../interfaces/observation-browser-service';
import { observationError } from '../validation/observation-errors';

function clauseValue(row: ObservedExecution, column: string) {
  switch (column) {
    case 'query': return row.input;
    case 'finalResult': return row.output;
    case 'latency': return row.latencyMs;
    case 'skill': return row.skills ?? [];
    case 'agents': return row.agents ?? [];
    case 'status': return row.traceStatus;
    default: return row[column as keyof ObservedExecution];
  }
}

function matchesClause(row: ObservedExecution, { column, operator, value }: TraceSearchClause): boolean {
  const actual = clauseValue(row, column);
  if (operator === 'is null') return actual === undefined || actual === null;
  if (operator === 'is not null') return actual !== undefined && actual !== null;
  if (actual === undefined || actual === null) return false;
  if (Array.isArray(value)) {
    const entries = Array.isArray(actual) ? actual : [actual];
    if (operator === 'all of') return value.every(item => entries.includes(item));
    const intersects = value.some(item => entries.includes(item));
    return operator === 'none of' ? !intersects : intersects;
  }
  if (operator === '=') return typeof value === 'string' && typeof actual === 'string' ? actual.toLowerCase() === value.toLowerCase() : actual === value;
  if (typeof actual === 'string' && typeof value === 'string' && column !== 'timestamp') {
    const text = actual.toLowerCase();
    const term = value.toLowerCase();
    switch (operator) {
      case 'contains': return text.includes(term);
      case 'does not contain': return !text.includes(term);
      case 'starts with': return text.startsWith(term);
      case 'ends with': return text.endsWith(term);
      default: return false;
    }
  }
  const left = column === 'timestamp' && typeof actual === 'string' ? Date.parse(actual) : actual;
  const right = column === 'timestamp' && typeof value === 'string' ? Date.parse(value) : value;
  if (typeof left !== 'number' || typeof right !== 'number') return false;
  switch (operator) {
    case '>': return left > right;
    case '<': return left < right;
    case '>=': return left >= right;
    case '<=': return left <= right;
    default: return false;
  }
}

export function matchesSelector(row: ObservedExecution, selector: ExecutionSelector): boolean {
  if ('executionId' in selector) return row.executionId === selector.executionId;
  if ('taskId' in selector) return row.taskId === selector.taskId;
  return Date.parse(row.timestamp) === Date.parse(selector.timestamp) &&
    row.framework === selector.framework && row.input === selector.query;
}

export function matchesExecution(row: ObservedExecution, q: ObservedExecutionQuery): boolean {
  const term = q.query?.toLowerCase();
  const timestamp = Date.parse(row.timestamp);
  const framework = row.framework?.trim().toLowerCase();
  const platform = row.platform?.trim().toLowerCase();
  const harness = framework && framework !== 'unknown' ? framework : platform === 'unknown' ? '' : platform ?? '';
  if (term && ![row.input, row.output, row.taskId, row.executionId, row.traceId].some(text => text?.toLowerCase().includes(term))) return false;
  return (!q.excludeExecutionIds?.includes(row.executionId)) && (q.timeFrom === undefined || timestamp >= q.timeFrom) && (q.timeTo === undefined || timestamp < q.timeTo) &&
    (!q.tagIds || q.tagIds.every(id => row.tags?.some(tag => tag.id === id))) &&
    (!q.executionId || row.executionId === q.executionId) && (!q.taskId || row.taskId === q.taskId) &&
    (!q.traceId || row.traceId === q.traceId) && (!q.framework || row.framework === q.framework || row.platform === q.framework) &&
    (!q.agentNames || q.agentNames.includes(row.agentName ?? '')) && (!q.agentHarnesses || q.agentHarnesses.includes(harness)) &&
    (!q.agentName || row.agentName === q.agentName) && (!q.sourceKind || row.sourceKind === q.sourceKind) &&
    (!q.traceHost || row.traceHost === q.traceHost) &&
    (!q.traceUser || row.traceUser === q.traceUser) && (!q.ownership || row.ownership === q.ownership) &&
    (!q.scope || q.scope === 'all' || row.isSubagent === (q.scope === 'subagent')) &&
    (!q.status || row.traceStatus === q.status || row.status === q.status) &&
    (!q.anomaly || row.anomaly === q.anomaly) && (!q.model || row.model === q.model) && (!q.skill || row.skills?.includes(q.skill) === true) &&
    (q.ok === undefined || (row.traceStatus === 'success') === q.ok) &&
    (q.view !== 'experiment' || (!row.isSubagent && framework !== 'evaluator' && platform !== 'evaluator')) &&
    (!q.filters || q.filters.every(clause => matchesClause(row, clause)));
}

export function compareExecutions(left: ObservedExecution, right: ObservedExecution, q: ObservedExecutionQuery): number {
  const difference = q.sort === 'agent' ? (left.agentName ?? '').localeCompare(right.agentName ?? '') :
    q.sort === 'status' ? left.traceStatus.localeCompare(right.traceStatus) :
    q.sort === 'tokens' ? (left.tokens ?? 0) - (right.tokens ?? 0) : Date.parse(left.timestamp) - Date.parse(right.timestamp);
  return (q.dir === 'asc' ? difference : -difference) || left.executionId.localeCompare(right.executionId);
}

export function readObservationPage<T>(
  context: WorkspaceContext, rows: readonly T[], q: { readonly cursor?: string; readonly page?: number }, key: (row: T) => string, limit: number,
): Page<T> {
  const { cursor, page, ...filters } = q;
  const scope = createHash('sha256').update(JSON.stringify([context.projectId, context.workspaceId, context.principalId, filters])).digest('base64url');
  let from = ((page ?? 1) - 1) * limit;
  if (cursor) {
    const invalid = () => observationError('OBSERVATION_CURSOR_INVALID', 'invalid-input', 'The cursor does not match the selected query.');
    const [digest, id, extra] = cursor.split('.');
    if (digest !== scope || !id || extra !== undefined) throw invalid();
    const previous = rows.findIndex(row => Buffer.from(key(row)).toString('base64url') === id);
    if (previous < 0) throw invalid();
    from = previous + 1;
  }
  const items = rows.slice(from, from + limit);
  const last = items.at(-1);
  return from + limit < rows.length && last !== undefined
    ? { items, nextCursor: scope + '.' + Buffer.from(key(last)).toString('base64url') } : { items };
}

export function summarizeTraceList(rows: readonly ObservedExecution[], includeFilterOptions = false): TraceListStatistics {
  const choices = (values: (string | undefined)[]) =>
    [...new Set(values.filter((value): value is string => !!value))].sort().slice(0, 200);
  const filterOptions = includeFilterOptions ? {
    frameworks: choices(rows.map(row => row.framework ?? row.platform)),
    sources: choices(rows.map(row => row.sourceKind)),
    agents: choices(rows.map(row => row.agentName)),
    users: choices(rows.map(row => row.traceUser)),
    ...(rows.some(row => row.traceHost) && { hosts: choices(rows.map(row => row.traceHost)) }),
  } : undefined;
  let failedCount = 0;
  let latencyMs = 0;
  let tools = 0;
  let failures = 0;
  for (const row of rows) {
    if (row.traceStatus === 'failed') failedCount += 1;
    latencyMs += row.latencyMs ?? 0;
    tools += row.toolCallCount ?? 0;
    failures += row.toolCallErrorCount ?? 0;
  }
  return {
    total: rows.length,
    ...(filterOptions && { filterOptions }),
    failedCount,
    avgLatencyMs: rows.length ? latencyMs / rows.length : 0,
    toolErrorRate: tools ? Math.round(failures * 1000 / tools) / 10 : 0,
  };
}

export const traceFacetLimit = 200;

export function summarizeTraceFacet(rows: readonly ObservedExecution[], column: TraceFacetColumn): TraceFacetValue[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (column !== 'skill' && row.isSubagent !== (column === 'subagentType')) continue;
    const values = column === 'skill' ? new Set(row.skills) : [row[column]];
    for (const value of values) {
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return [...counts].map(([value, count]) => ({ value, count }))
    .sort((left, right) => right.count - left.count || Buffer.compare(Buffer.from(left.value), Buffer.from(right.value)))
    .slice(0, traceFacetLimit);
}

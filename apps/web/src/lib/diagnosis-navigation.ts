import { getSafeLoginReturnTo } from './api/login';

type Search = Pick<URLSearchParams, 'get'> | Readonly<Record<string, string | string[] | undefined>>;
export type FaultSelector = { executionId: string } | { taskId: string };

export const faultPageSizes = [20, 50, 100] as const;
export const faultTimeWindows: Readonly<Record<string, number>> = {
  '1h': 3_600_000, '3h': 10_800_000, '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000,
};
const defaults = { ownership: 'user', agent: 'all', skill: 'all', platform: 'all', anomaly: 'yes', range: 'all', page: 1, pageSize: 20 };
export type FaultFilters = typeof defaults;

export function diagnosisSearchValue(query: Search, key: string): string | undefined {
  const value = 'get' in query && typeof query.get === 'function' ? query.get(key)
    : (query as Readonly<Record<string, string | string[] | undefined>>)[key];
  return typeof value === 'string' && value.trim() && value.length <= 2048 ? value : undefined;
}

export function readFaultFilters(query: Search): FaultFilters {
  const read = (key: string) => diagnosisSearchValue(query, key);
  const ownership = read('ownership');
  const anomaly = read('anomaly');
  const range = read('range');
  const page = Number(read('page'));
  const pageSize = Number(read('pageSize'));
  return {
    ownership: ownership === 'all' || ownership === 'system' ? ownership : defaults.ownership,
    agent: read('agent') ?? defaults.agent,
    skill: read('skill') ?? defaults.skill,
    platform: read('platform') ?? defaults.platform,
    anomaly: anomaly === 'all' || anomaly === 'no' ? anomaly : defaults.anomaly,
    range: range && Object.hasOwn(faultTimeWindows, range) ? range : defaults.range,
    page: Number.isSafeInteger(page) && page > 0 ? page : defaults.page,
    pageSize: faultPageSizes.some(size => size === pageSize) ? pageSize : defaults.pageSize,
  };
}

export function readFaultSelector(query: Search): FaultSelector | undefined {
  const executionId = diagnosisSearchValue(query, 'executionId');
  if (executionId) return { executionId };
  const taskId = diagnosisSearchValue(query, 'taskId');
  if (taskId) return { taskId };
}

export function faultHref(filters: FaultFilters = defaults, selector?: FaultSelector): string {
  const query = new URLSearchParams();
  for (const field of Object.keys(defaults) as (keyof FaultFilters)[]) {
    if (filters[field] !== defaults[field]) query.set(field, String(filters[field]));
  }
  if (selector) {
    if ('executionId' in selector) query.set('executionId', selector.executionId);
    else query.set('taskId', selector.taskId);
  }
  return query.size ? '/fault?' + query : '/fault';
}

export function safeDiagnosisReturnTo(value: string | undefined, fallback: string): string {
  const candidate = getSafeLoginReturnTo(value);
  if (candidate === '/trace' && value !== '/trace') return fallback;
  const target = new URL(candidate, 'https://agent-insight.invalid');
  if (target.pathname === '/fault' && !target.searchParams.has('runId')) {
    return faultHref(readFaultFilters(target.searchParams), readFaultSelector(target.searchParams));
  }
  return /^\/trace(?:\/[a-z0-9_.-]+)?$/i.test(target.pathname) ? candidate : fallback;
}

export function diagnosisFormHref(traceId?: string, returnTo?: string): string {
  const query = new URLSearchParams();
  if (traceId) query.set('traceId', traceId);
  if (returnTo) query.set('returnTo', returnTo);
  return query.size ? '/diagnosis-runs/new?' + query : '/diagnosis-runs/new';
}

export function diagnosisReportHref(runId: string, returnTo?: string): string {
  return '/diagnosis-runs/' + encodeURIComponent(runId) + (returnTo ? '?' + new URLSearchParams({ returnTo }) : '');
}

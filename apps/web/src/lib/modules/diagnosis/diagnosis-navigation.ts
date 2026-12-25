import { getSafeLoginReturnTo } from '../../api/modules/project-auth/login';

type Search = Pick<URLSearchParams, 'get'> | Readonly<Record<string, string | string[] | undefined>>;

export function diagnosisSearchValue(query: Search, key: string): string | undefined {
  const value = 'get' in query && typeof query.get === 'function' ? query.get(key)
    : (query as Readonly<Record<string, string | string[] | undefined>>)[key];
  return typeof value === 'string' && value.trim() && value.length <= 2048 ? value : undefined;
}

export function safeDiagnosisReturnTo(value: string | undefined, fallback: string): string {
  const candidate = getSafeLoginReturnTo(value);
  if (candidate === '/trace' && value !== '/trace') return fallback;
  const target = new URL(candidate, 'https://agent-insight.invalid');
  if (target.pathname === '/diagnosis' && !target.searchParams.has('runId')) return candidate;
  return /^\/trace(?:\/[a-z0-9_.-]+)?$/i.test(target.pathname)
    || /^\/experiments\/[a-z0-9_-]+(?:\/cases\/[a-z0-9_.-]+)?$/i.test(target.pathname) ? candidate : fallback;
}

export function diagnosisWorkspaceHref(executionId?: string, returnTo?: string): string {
  const query = new URLSearchParams();
  if (executionId) query.set('executionId', executionId);
  if (returnTo) query.set('returnTo', returnTo);
  return query.size ? '/diagnosis?' + query : '/diagnosis';
}

export function diagnosisReportHref(runId: string, returnTo?: string): string {
  return '/diagnosis/runs/' + encodeURIComponent(runId) + (returnTo ? '?' + new URLSearchParams({ returnTo }) : '');
}

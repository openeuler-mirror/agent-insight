'use client';

import Link from 'next/link';
import { TraceClauseEditor } from './TraceClauseEditor';
import { traceClauseFromDraft, type TraceClauseDraft } from '@/lib/api/trace-clauses';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api/observation';
import { createTraceOperations, traceFilterKeys, traceFilterParams, type TraceFilters, type TraceRun } from '@/lib/api/trace-operations';
import { createVersionManagementApi, type TraceTag } from '@/lib/api/version-management';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createTraceOperations();
const catalog = createVersionManagementApi();
const selectStyle = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm';
const runtimeStates = (translate: Translate) => ({ running: translate('observation.trace-search.running'), success: translate('observation.trace-search.success'), failed: translate('observation.trace-search.failed'), interrupted: translate('observation.trace-search.interrupted'), timed_out: translate('observation.trace-search.timeout') });
const statusLabels = (translate: Translate): Record<string, string> => ({ ...runtimeStates(translate), evaluating: translate('observation.trace-search.evaluating'), passed: translate('observation.trace-search.passed'), unscored: translate('observation.trace-search.unscored') });
const fields = (translate: Translate) => ([
  ['query', translate('observation.trace-search.task-content-or-id')], ['agentName', 'Agent'], ['framework', translate('observation.trace-search.framework')], ['skill', 'Skill'],
  ['sourceKind', translate('observation.trace-search.source')], ['traceUser', translate('observation.trace-search.reporting-user')],
] as const);

function localDate(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return '';
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function filtersFromForm(form: HTMLFormElement): TraceFilters {
  const data = new FormData(form);
  const filters: TraceFilters = {};
  for (const key of traceFilterKeys) {
    const value = key === 'tagIds' ? data.getAll(key).join(',') : data.get(key);
    if (typeof value === 'string' && value.trim()) filters[key] = value.trim();
  }
  return filters;
}

export function TraceSearch({ projectId, filters }: { projectId: string; filters: TraceFilters }) {
  const { t: translate, localeTag } = useI18n();
  const router = useRouter();
  const [items, setItems] = useState<TraceRun[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [tags, setTags] = useState<TraceTag[]>([]);
  const [tagError, setTagError] = useState<unknown>();
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [inputError, setInputError] = useState<unknown>();
  const request = useRef<AbortController | null>(null);
  const [clauses, setClauses] = useState<TraceClauseDraft[]>([]);
  const [dates, setDates] = useState({ from: '', to: '' });

  useEffect(() => {
    const active = new AbortController();
    setDates({ from: localDate(filters.timeFrom), to: localDate(filters.timeTo) });
    catalog.tags(projectId, active.signal).then(
      result => { if (!active.signal.aborted) setTags(result); },
      failure => { if (!active.signal.aborted) setTagError(failure); },
    );
    return () => active.abort();
  }, [projectId, filters.timeFrom, filters.timeTo]);

  useEffect(() => {
    const active = request.current = new AbortController();
    setLoading(true); setError(undefined); setCursor(undefined);
    api.list(projectId, filters, undefined, active.signal).then(
      result => { if (!active.signal.aborted) { setItems(result.items); setCursor(result.nextCursor); } },
      failure => { if (!active.signal.aborted) setError(failure); },
    ).finally(() => { if (!active.signal.aborted) setLoading(false); });
    return () => request.current?.abort();
  }, [projectId, filters, revision]);

  async function more() {
    if (!cursor || loading) return;
    const active = request.current = new AbortController();
    setLoading(true);
    setError(undefined);
    try {
      const result = await api.list(projectId, filters, cursor, active.signal);
      if (active.signal.aborted) return;
      setItems(previous => [...new Map([...previous, ...result.items].map(item => [item.executionId, item])).values()]);
      setCursor(result.nextCursor);
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      if (!active.signal.aborted) setLoading(false);
    }
  }

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setInputError(undefined);
    try {
      const input = filtersFromForm(event.currentTarget);
      if (clauses.length) input.filters = JSON.stringify(clauses.map(traceClauseFromDraft));
      const params = traceFilterParams(input);
      params.set('view', 'search');
      router.push(`/trace?${params}`);
    } catch (failure) {
      setInputError(failure);
    }
  }

  const attachedTagIds = filters.tagIds?.split(',').filter(Boolean) ?? [];
  const namedTags = new Set(tags.map(tag => tag.id));
  return <section aria-label={translate('observation.trace-search.filter-execution-records')} className="space-y-4">
    <form onSubmit={apply} className="space-y-3 rounded-md border border-border p-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {fields(translate).map(([name, label]) => <label key={name} className="grid gap-1 text-sm">{label}
          <Input name={name} defaultValue={filters[name]} maxLength={300} />
        </label>)}
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.start-time')}<Input name="timeFrom" type="datetime-local" value={dates.from}
          onChange={event => setDates({ ...dates, from: event.target.value })} /></label>
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.end-time')}<Input name="timeTo" type="datetime-local" value={dates.to}
          onChange={event => setDates({ ...dates, to: event.target.value })} /></label>
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.ownership')}<select name="ownership" defaultValue={filters.ownership ?? ''} className={selectStyle}>
          <option value="">{translate('observation.trace-search.all')}</option><option value="user">{translate('observation.trace-search.user')}</option><option value="system">{translate('observation.trace-search.system')}</option>
        </select></label>
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.agent-level')}<select name="scope" className={selectStyle} defaultValue={filters.scope ?? ''}>
          <option value="">{translate('observation.trace-search.default')}</option><option value="main">{translate('observation.trace-search.root-agent')}</option><option value="subagent">{translate('observation.trace-search.subagent')}</option><option value="all">{translate('observation.trace-search.all')}</option>
        </select></label>
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.status')}<select name="status" className={selectStyle} defaultValue={filters.status ?? ''}>
          <option value="">{translate('observation.trace-search.all')}</option>
          {Object.entries(runtimeStates(translate)).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.reliability-anomalies')}<select name="anomaly" className={selectStyle} defaultValue={filters.anomaly ?? ''}>
          <option value="">{translate('observation.trace-search.all')}</option><option value="abnormal">{translate('observation.trace-search.anomaly-detected')}</option>
          <option value="detecting">{translate('observation.trace-search.detecting')}</option><option value="normal">{translate('observation.trace-search.no-anomalies')}</option>
        </select></label>
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.preset-time-range')}<select className={selectStyle} defaultValue="custom" onChange={event => {
          const minutes = Number(event.target.value);
          const now = Date.now();
          if (event.target.value === 'all') setDates({ from: '', to: '' });
          else if (Number.isFinite(minutes)) setDates({
            from: localDate(new Date(now - minutes * 60_000).toISOString()), to: localDate(new Date(now).toISOString()),
          });
        }}>
          <option value="custom">{translate('observation.trace-search.current-filter-range')}</option><option value="all">{translate('observation.trace-search.all-time')}</option>
          <option value="30">{translate('observation.trace-search.last-30-minutes')}</option><option value="60">{translate('observation.trace-search.last-hour')}</option>
          <option value="1440">{translate('observation.trace-search.last-24-hours')}</option><option value="10080">{translate('observation.trace-search.last-7-days')}</option>
        </select></label>
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.sort-by')}<select name="sort" className={selectStyle} defaultValue={filters.sort ?? 'timestamp'}>
          <option value="timestamp">{translate('observation.trace-search.time')}</option><option value="agent">Agent</option>
          <option value="status">{translate('observation.trace-search.evaluation-status')}</option><option value="tokens">{translate('observation.trace-search.token-count')}</option>
        </select></label>
        <label className="grid gap-1 text-sm">{translate('observation.trace-search.sort-direction')}<select name="dir" className={selectStyle} defaultValue={filters.dir ?? 'desc'}>
          <option value="desc">{translate('observation.trace-search.descending')}</option><option value="asc">{translate('observation.trace-search.ascending')}</option>
        </select></label>
      </div>
      <label className="block text-sm">{translate('observation.trace-search.version-and-business-tags')}
        <select name="tagIds" multiple defaultValue={attachedTagIds}
          className="mt-1 block max-h-24 w-full rounded-md border border-input bg-background p-1.5">
          {attachedTagIds.filter(id => !namedTags.has(id)).map(id => <option key={id} value={id}>{id}</option>)}
          {tags.map(tag => <option key={tag.id} value={tag.id}>{tag.name} · {tag.kind === 'version' ? translate('observation.trace-search.version') : translate('observation.trace-search.business')}</option>)}
        </select>
      </label>
      <TraceClauseEditor initial={filters.filters} onChange={setClauses} />
      {tagError !== undefined && <p role="alert" className="text-sm text-error">{errorMessage(tagError)}</p>}
      {inputError !== undefined && <p role="alert" className="text-sm text-error">{errorMessage(inputError)}</p>}
      <div className="flex gap-2"><Button type="submit">{translate('observation.trace-search.filters')}</Button><Button asChild variant="outline"><Link href="/trace">{translate('observation.trace-search.back-to-the-trace-list')}</Link></Button></div>
    </form>
    {error !== undefined && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>
      <Button size="sm" variant="outline" onClick={() => setRevision(previous => previous + 1)}>{translate('observation.trace-search.reload')}</Button>
    </div>}
    {loading && !items.length && <p role="status" className="text-sm text-foreground-muted">{translate('observation.trace-search.querying-records')}</p>}
    {!loading && !items.length && error === undefined && <p className="text-sm text-foreground-muted">{translate('observation.trace-search.no-matching-execution-records')}</p>}
    {items.length > 0 && <div className="overflow-auto rounded-md border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-background-secondary">
          <tr>{[translate('observation.trace-search.tasks'), 'Agent', translate('observation.trace-search.platform'), translate('observation.trace-search.time'), translate('observation.trace-search.tags'), translate('observation.trace-search.status-2')].map(label => <th key={label} className="p-3">{label}</th>)}</tr>
        </thead>
        <tbody>{items.map(item => <tr key={item.executionId} className="border-t border-border">
          <td className="max-w-sm break-words p-3"><Link className="text-primary hover:underline" href={item.traceId
            ? `/trace/${encodeURIComponent(item.traceId)}` : `/fault?${new URLSearchParams({ executionId: item.executionId })}`}>
            {item.input || item.executionId}</Link></td>
          <td className="p-3">{item.agentName ?? '—'}</td><td className="p-3">{item.platform ?? '—'}</td>
          <td className="whitespace-nowrap p-3">{new Date(item.timestamp).toLocaleString(localeTag)}</td>
          <td className="p-3">{item.tags?.map(tag => tag.name).join('、') || '—'}</td>
          <td className="p-3">{statusLabels(translate)[item.traceStatus ?? item.status] ?? item.traceStatus ?? item.status}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {cursor && <Button variant="outline" disabled={loading} onClick={() => void more()}>{loading ? translate('observation.trace-search.loading') : translate('observation.trace-search.load-more')}</Button>}
  </section>;
}

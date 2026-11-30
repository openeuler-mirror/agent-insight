'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createAgentOverviewApi, type AgentQuery, type AgentSummary } from '@/lib/api/agent-overview';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';

const api = createAgentOverviewApi();
const selectClass = 'rounded-md border border-border bg-background px-2 py-1.5 text-sm';

export function AgentOverview({ projectId }: { projectId: string }) {
  const { t: translate, localeTag } = useI18n();
  const [query, setQuery] = useState<AgentQuery>({});
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<Awaited<ReturnType<typeof api.list>>>();
  const [listError, setListError] = useState<unknown>();
  const [inputError, setInputError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [target, setTarget] = useState<AgentSummary>();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>();
  const [deleted, setDeleted] = useState('');
  const deletion = useRef<AbortController>(undefined);

  useEffect(() => () => deletion.current?.abort(), []);
  useEffect(() => {
    const request = new AbortController();
    void api.list(projectId, { ...query, cursor: cursors.at(-1) }, request.signal).then(
      data => { if (!request.signal.aborted) setPage(data); },
      error => { if (!request.signal.aborted) setListError(error); },
    );
    return () => request.abort();
  }, [projectId, query, cursors, refresh]);

  function clearPage() {
    setPage(undefined);
    setListError(undefined);
  }

  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const filter = new FormData(event.currentTarget);
    const from = filter.get('from');
    const to = filter.get('to');
    if (from && to && String(from) >= String(to)) {
      setInputError(translate('observation.agent-overview.start-time-must-be-before-end-time-web'));
      return;
    }
    setInputError('');
    clearPage();
    setCursors([]);
    const ownership = filter.get('agentOwnership');
    const layer = filter.get('agentType');
    setQuery({
      platform: String(filter.get('platform') ?? '').trim(),
      from: from ? new Date(String(from)).toISOString() : undefined,
      to: to ? new Date(String(to)).toISOString() : undefined,
      agentOwnership: ownership === 'system' || ownership === 'user' ? ownership : undefined,
      agentType: layer === 'main' || layer === 'subagent' ? layer : undefined,
      sort: filter.get('sort') as AgentQuery['sort'],
    });
  }

  async function removeAgent() {
    if (!target || deletion.current) return;
    const request = new AbortController();
    deletion.current = request;
    setDeleting(true);
    setDeleteError(undefined);
    setDeleted('');
    try {
      const result = await api.remove(projectId, target.id, request.signal);
      if (request.signal.aborted) return;
      setTarget(undefined);
      setDeleted(translate('observation.agent-overview.deleted') + target.name + translate('observation.agent-overview.involving') + result.deletedTraces + translate('observation.agent-overview.traces'));
      clearPage();
      setCursors([]);
      setRefresh(count => count + 1);
    } catch (error) {
      if (!request.signal.aborted) setDeleteError(error);
    } finally {
      deletion.current = undefined;
      if (!request.signal.aborted) setDeleting(false);
    }
  }

  return (
    <>
      <PageHeader title={translate('observation.agent-overview.agent-overview')} actions={
        <Button variant="outline" size="sm" onClick={() => { clearPage(); setRefresh(count => count + 1); }}>{translate('observation.agent-overview.refresh')}</Button>
      } />
      <form className="mb-4 flex flex-wrap items-end gap-3" onSubmit={filter}>
        <label className="grid gap-1 text-sm">{translate('observation.agent-overview.platform')}<Input name="platform" maxLength={128} placeholder={translate('observation.agent-overview.all-platforms')} /></label>
        <label className="grid gap-1 text-sm">{translate('observation.agent-overview.level')}
          <select className={selectClass} name="agentType"><option value="">{translate('observation.agent-overview.all')}</option><option value="main">{translate('observation.agent-overview.root-agent')}</option><option value="subagent">{translate('observation.agent-overview.subagent')}</option></select>
        </label>
        <label className="grid gap-1 text-sm">{translate('observation.agent-overview.ownership')}
          <select className={selectClass} name="agentOwnership"><option value="">{translate('observation.agent-overview.all')}</option><option value="user">{translate('observation.agent-overview.user')}</option><option value="system">{translate('observation.agent-overview.system')}</option></select>
        </label>
        <label className="grid gap-1 text-sm">{translate('observation.agent-overview.last-execution-since')}<Input type="datetime-local" name="from" /></label>
        <label className="grid gap-1 text-sm">{translate('observation.agent-overview.last-execution-until')}<Input type="datetime-local" name="to" /></label>
        <label className="grid gap-1 text-sm">{translate('observation.agent-overview.sort-by')}
          <select className={selectClass} name="sort">
            <option value="lastExecutedDesc">{translate('observation.agent-overview.newest-first')}</option><option value="lastExecutedAsc">{translate('observation.agent-overview.oldest-first')}</option>
            <option value="platformAsc">{translate('observation.agent-overview.by-platform')}</option><option value="nameAsc">{translate('observation.agent-overview.by-name')}</option>
          </select>
        </label>
        <Button type="submit" size="sm">{translate('observation.agent-overview.apply-filter')}</Button>
      </form>
      {inputError && <p className="mb-3 text-sm text-error" role="alert">{inputError}</p>}
      {listError !== undefined && <div role="alert" className="mb-3 space-y-2 rounded-md border border-border p-4">
        <p className="break-words text-sm text-error">{errorMessage(listError)}</p>
        {listError instanceof ApiRequestError && listError.status === 401 &&
          <Link href="/login" className="text-sm text-primary hover:underline">{translate('observation.agent-overview.connect-to-project')}</Link>}
      </div>}
      {deleted && <p role="status" className="mb-3 text-sm">{deleted}</p>}
      {!page && listError === undefined && <p role="status" className="text-sm text-foreground-muted">{translate('observation.agent-overview.loading-agents')}</p>}
      {page?.items.length === 0 && <p className="text-sm text-foreground-muted">{translate('observation.agent-overview.no-matching-agents')}</p>}
      {target && (
        <section className="mb-4 space-y-3 rounded-md border border-border p-4 text-sm" aria-label={translate('observation.agent-overview.delete-agent')}>
          <p>{translate('observation.agent-overview.confirm-delete')}{" "}<strong>{target.name}</strong>{" "}{translate('observation.agent-overview.its-linked-traces-will-also-be-permanently')}</p>
          {deleteError !== undefined && <p role="alert" className="break-words text-error">{errorMessage(deleteError)}</p>}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={deleting} onClick={() => setTarget(undefined)}>{translate('observation.agent-overview.cancel')}</Button>
            <Button variant="destructive" size="sm" disabled={deleting} onClick={() => void removeAgent()}>
              {deleting ? translate('observation.agent-overview.deleting') : translate('observation.agent-overview.confirm-delete-2')}
            </Button>
          </div>
        </section>
      )}
      {page && page.items.length > 0 && <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {page.items.map(item => (
          <li key={item.id} className="rounded-md border border-border bg-background-secondary p-4 text-sm">
            <h2 className="break-words text-base font-medium">{item.name}</h2>
            {item.description && <p className="mt-1 break-words text-foreground-muted">{item.description}</p>}
            <dl className="mt-3 grid grid-cols-2 gap-2">
              <div><dt className="text-foreground-muted">{translate('observation.agent-overview.platform')}</dt><dd>{item.platform}</dd></div>
              <div><dt className="text-foreground-muted">{translate('observation.agent-overview.level')}</dt><dd>{item.agentType === 'main' ? translate('observation.agent-overview.root-agent') : translate('observation.agent-overview.subagent')}</dd></div>
              <div><dt className="text-foreground-muted">{translate('observation.agent-overview.ownership')}</dt><dd>{item.agentOwnership === 'system' ? translate('observation.agent-overview.system') : translate('observation.agent-overview.user')}</dd></div>
              <div><dt className="text-foreground-muted">{translate('observation.agent-overview.calls-today')}</dt><dd>{item.todayCalls.toLocaleString(localeTag)}</dd></div>
              <div className="col-span-2"><dt className="text-foreground-muted">{translate('observation.agent-overview.last-execution')}</dt><dd>{item.lastExecutedAt ? new Date(item.lastExecutedAt).toLocaleString(localeTag) : translate('observation.agent-overview.none-yet')}</dd></div>
            </dl>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" asChild>
                <Link href={`/trace?${new URLSearchParams({
                  view: 'search', agentName: item.name, framework: item.platform,
                  ownership: item.agentOwnership, scope: item.agentType === 'main' ? 'main' : 'subagent',
                })}`}>{translate('observation.agent-overview.view-trace')}</Link>
              </Button>
              <Button size="sm" variant="outline" asChild>
                <Link href={`/version-analysis?${new URLSearchParams({ agentName: item.name, platform: item.platform })}`}>{translate('observation.agent-overview.version-analysis')}</Link>
              </Button>
            </div>
            {item.agentOwnership === 'user' && <Button variant="outline" size="sm" className="mt-3" disabled={deleting}
              onClick={() => { setTarget(item); setDeleteError(undefined); }} aria-label={translate('observation.agent-overview.delete') + item.name}>{translate('observation.agent-overview.delete-2')}</Button>}
          </li>
        ))}
      </ul>}
      {(cursors.length > 0 || page?.nextCursor) && <div className="mt-4 flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={cursors.length === 0 || !page}
          onClick={() => { clearPage(); setCursors(items => items.slice(0, -1)); }}>{translate('observation.agent-overview.previous')}</Button>
        <span className="text-sm text-foreground-muted">{translate('observation.agent-overview.page')}{" "}{cursors.length + 1}{" "}{translate('observation.agent-overview.punctuation')}</span>
        <Button variant="outline" size="sm" disabled={!page?.nextCursor} onClick={() => {
          const cursor = page?.nextCursor;
          if (cursor) { clearPage(); setCursors(items => [...items, cursor]); }
        }}>{translate('observation.agent-overview.next')}</Button>
      </div>}
    </>
  );
}

'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { CircleHelp, Database, Loader2, Network, RefreshCw, Trash2, Users, X } from 'lucide-react';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createAgentOverviewApi, type AgentQuery, type AgentSummary } from '@/lib/api/agent-overview';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import { useI18n } from '@/i18n/provider';
import { AgentEvaluationVersions } from './AgentEvaluationVersions';

const api = createAgentOverviewApi();
const selectClass = 'h-9 w-full min-w-0 cursor-pointer rounded-[10px] border border-border bg-background px-3 text-xs font-medium text-foreground';
const filterLabel = 'grid min-w-0 gap-1.5 text-[10.5px] font-semibold text-foreground-muted';
const platformLabels = new Map([
  ['langfuse-langgraph', 'Langfuse-Langgraph'], ['opencode', 'OpenCode'],
  ['openjiuwen', 'openJiuwen'], ['jiuwen', 'openJiuwen'], ['claude', 'Claude Code'], ['claudecode', 'Claude Code'],
  ['hermes', 'Hermes'], ['openclaw', 'OpenClaw'], ['xiaoo', 'xiaoO'], ['qwenpaw', 'QwenPaw'], ['workbuddy', 'WorkBuddy'],
]);
const platformLabel = (name: string) => platformLabels.get(name.toLowerCase()) ?? name;

function relativeExecution(value: string, localeTag: string) {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  const time = new Intl.RelativeTimeFormat(localeTag, { numeric: 'always' });
  if (minutes < 60) return time.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? time.format(-hours, 'hour') : time.format(-Math.floor(hours / 24), 'day');
}

const platformOptions = ['opencode', 'openclaw', 'hermes', 'llamaindex', 'trae', 'qoder', 'qwenpaw', 'codex', 'qwencode', 'pi-agent', 'workbuddy', 'unknown'];
const timeOptions = [['all', 'nav.filterDefaultOption'], ['1h', 'nav.last1Hour'], ['24h', 'nav.last24Hours'],
  ['7d', 'nav.last7Days'], ['exact', 'nav.exactTimeOption']] as const;
type TimeRange = typeof timeOptions[number][0];
type SelectedAgentFilters = { platform: string; time: TimeRange; agentType: string; ownership: string; sort: NonNullable<AgentQuery['sort']>; from: string; to: string };
const defaults: SelectedAgentFilters = { platform: 'opencode', time: '1h', agentType: 'main', ownership: 'user', sort: 'lastExecutedDesc', from: '', to: '' };
const hours = { '1h': 1, '24h': 24, '7d': 168 };

function exactValue(date: Date) {
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

function initialFilters(search: Record<string, string | string[] | undefined>): SelectedAgentFilters {
  const str = (key: string) => typeof search[key] === 'string' ? search[key] : undefined;
  const time = str('executionTime');
  const agentType = str('agentLayer');
  const owner = str('ownership');
  const sort = str('sortBy');
  return {
    ...defaults,
    platform: str('platform') ?? defaults.platform,
    time: timeOptions.find(option => option[0] === time)?.[0] ?? defaults.time,
    agentType: agentType === 'all' || agentType === 'subagent' ? agentType : defaults.agentType,
    ownership: owner === 'all' || owner === 'system' ? owner : defaults.ownership,
    sort: sort === 'nameAsc' || sort === 'platformAsc' || sort === 'lastExecutedAsc' ? sort : defaults.sort,
    from: Number.isFinite(Date.parse(str('exactStartAt') ?? '')) ? str('exactStartAt')! : '',
    to: Number.isFinite(Date.parse(str('exactEndAt') ?? '')) ? str('exactEndAt')! : '',
  };
}

function agentOverviewPath(selected: SelectedAgentFilters) {
  const params = new URLSearchParams();
  if (selected.platform !== defaults.platform) params.set('platform', selected.platform);
  if (selected.time !== defaults.time) params.set('executionTime', selected.time);
  if (selected.agentType !== defaults.agentType) params.set('agentLayer', selected.agentType);
  if (selected.ownership !== defaults.ownership) params.set('ownership', selected.ownership);
  if (selected.sort !== defaults.sort) params.set('sortBy', selected.sort);
  if (selected.time === 'exact') {
    if (selected.from) params.set('exactStartAt', selected.from);
    if (selected.to) params.set('exactEndAt', selected.to);
  }
  return params.size ? '/agents?' + params : '/agents';
}

export function AgentOverview({ projectId, search }: { projectId: string; search: Record<string, string | string[] | undefined> }) {
  const { t: translate, localeTag } = useI18n();
  const ownershipSelectId = useId();
  const ownershipHelpId = useId();
  const [filters, setFilters] = useState(() => initialFilters(search));
  const [draftRange, setDraftRange] = useState<{ from: string; to: string }>();
  const [reportedPlatforms, setReportedPlatforms] = useState<string[]>([]);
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
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const rangeDialog = useRef<HTMLDialogElement>(null);
  const pressedRangeBackdrop = useRef(false);
  const rangeOpen = draftRange !== undefined;

  useEffect(() => () => deletion.current?.abort(), []);
  useEffect(() => {
    const dialog = deleteDialog.current;
    if (target && dialog && !dialog.open) dialog.showModal();
  }, [target]);
  useEffect(() => {
    const dialog = rangeDialog.current;
    if (rangeOpen && dialog && !dialog.open) dialog.showModal();
  }, [rangeOpen]);
  useEffect(() => {
    const request = new AbortController();
    const time = Date.now();
    const from = filters.time === 'all' ? undefined :
      filters.time === 'exact' ? filters.from ? new Date(filters.from).toISOString() : undefined :
      new Date(time - hours[filters.time] * 3_600_000).toISOString();
    // The last instant selected in the dialog is included, while the REST upper bound is exclusive.
    const end = new Date(filters.time === 'exact' && filters.to ? Date.parse(filters.to) + 1 : NaN);
    const to = Number.isFinite(end.getTime()) ? end.toISOString() : undefined;
    void api.list(projectId, {
      platform: filters.platform === 'all' ? undefined : filters.platform,
      from, to,
      agentType: filters.agentType === 'main' || filters.agentType === 'subagent' ? filters.agentType : undefined,
      agentOwnership: filters.ownership === 'system' || filters.ownership === 'user' ? filters.ownership : undefined,
      sort: filters.sort, cursor: cursors.at(-1),
    }, request.signal).then(
      data => { if (!request.signal.aborted) setPage(data); },
      error => { if (!request.signal.aborted) setListError(error); },
    );
    return () => request.abort();
  }, [projectId, filters, cursors, refresh]);

  useEffect(() => {
    const request = new AbortController();
    void api.dashboard(projectId, request.signal).then(
      data => { if (!request.signal.aborted) setReportedPlatforms(data.availablePlatforms); },
      () => {},
    );
    return () => request.abort();
  }, [projectId]);

  function clearPage() {
    setPage(undefined);
    setListError(undefined);
  }

  function changeFilters(change: Partial<SelectedAgentFilters>) {
    const next = { ...filters, ...change };
    clearPage();
    setCursors([]);
    setFilters(next);
    window.history.replaceState(null, '', agentOverviewPath(next));
  }

  function showRange() {
    const now = Date.now();
    const duration = filters.time in hours ? hours[filters.time as keyof typeof hours] : 1;
    setDraftRange(filters.time === 'exact' ? { from: filters.from, to: filters.to } : {
      from: exactValue(new Date(now - duration * 3_600_000)),
      to: exactValue(new Date(now)),
    });
    setInputError('');
  }

  function applyRange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draftRange) return;
    const form = new FormData(event.currentTarget);
    const from = String(form.get('from') ?? '');
    const to = String(form.get('to') ?? '');
    const start = Date.parse(from);
    const end = Date.parse(to);
    if ((from && !Number.isFinite(start)) || (to && !Number.isFinite(end)) || start > end) {
      setInputError(translate('observation.agent-overview.start-time-must-be-before-end-time-web'));
      return;
    }
    setInputError('');
    rangeDialog.current?.close();
    changeFilters({ time: 'exact', from, to });
  }

  function dismissDelete() {
    if (deletion.current) return;
    deleteDialog.current?.close();
    setTarget(undefined);
  }

  async function removeAgent() {
    if (!target || deletion.current) return;
    const request = new AbortController();
    deletion.current = request;
    deleteDialog.current?.setAttribute('closedby', 'none');
    setDeleting(true);
    setDeleteError(undefined);
    setDeleted('');
    try {
      const result = await api.remove(projectId, target.id, request.signal);
      if (request.signal.aborted) return;
      deleteDialog.current?.close();
      setTarget(undefined);
      setDeleted(translate(target.agentType === 'subagent' ? 'observation.agent-overview.deleted-subagent' : 'observation.agent-overview.deleted-agent',
        { name: target.name, count: result.deletedTraces }));
      clearPage();
      setCursors([]);
      setRefresh(count => count + 1);
    } catch (error) {
      if (!request.signal.aborted) setDeleteError(error);
    } finally {
      deletion.current = undefined;
      if (!request.signal.aborted) {
        deleteDialog.current?.setAttribute('closedby', 'any');
        setDeleting(false);
      }
    }
  }

  const labels = {
    platform: translate('nav.filterPlatform'), time: translate('nav.filterTimeRange'), agentType: translate('nav.filterAgentKind'),
    ownership: translate('nav.filterAgentOwnership'), sort: translate('nav.filterSortBy'),
  };
  const sortable = [
    ['lastExecutedDesc', 'nav.sortLastExecutedDesc'], ['lastExecutedAsc', 'nav.sortLastExecutedAsc'],
    ['platformAsc', 'nav.sortPlatform'], ['nameAsc', 'nav.sortName'],
  ] as const;
  const all = translate('nav.filterDefaultOption');
  const timeLabel = translate(timeOptions.find(option => option[0] === filters.time)![1]);
  const formattedRange = filters.time === 'exact' && [filters.from, filters.to].some(Boolean)
    ? [filters.from, filters.to].map(value => value ? new Date(value).toLocaleString(localeTag) : '…').join(' – ')
    : '';
  const chips = [
    { key: 'platform', label: platformLabel(filters.platform), clear: { platform: 'all' }, visible: filters.platform !== 'all' },
    { key: 'time', label: formattedRange ? timeLabel + ' (' + formattedRange + ')' : timeLabel,
      clear: { time: defaults.time, from: '', to: '' }, visible: filters.time !== defaults.time },
    { key: 'agentType', label: translate(filters.agentType === 'main' ? 'nav.mainAgent' : 'nav.subAgent'), clear: { agentType: 'all' }, visible: filters.agentType !== 'all' },
    { key: 'ownership', label: translate(filters.ownership === 'user' ? 'nav.userAgent' : 'nav.systemAgent'), clear: { ownership: 'all' }, visible: filters.ownership !== 'all' },
    { key: 'sort', label: translate(sortable.find(option => option[0] === filters.sort)![1]), clear: { sort: defaults.sort }, visible: true },
  ] as const;
  const showReset = Object.keys(defaults).some(key => {
    const field = key as keyof SelectedAgentFilters;
    return filters[field] !== defaults[field];
  });
  const platforms = [...new Set([...platformOptions, ...reportedPlatforms, filters.platform].filter(value => value !== 'all'))];

  return <>
    <WorkspaceTopBar title={translate('nav.agents')} actions={
      <Button variant="outline" size="sm" onClick={() => { clearPage(); setCursors([]); setRefresh(count => count + 1); }}>
        <RefreshCw size={14} />{translate('observation.agent-overview.refresh')}
      </Button>
    } />
    <div className="px-[22px] pt-[18px] pb-7">
      <section className="space-y-4 rounded-[14px] border border-border bg-card p-[18px] shadow-sm">
        <header className="space-y-1">
          <h2 className="text-sm font-semibold">{translate('nav.agentFiltersTitle')}</h2>
          {page && <p className="text-xs text-foreground-muted">{translate('observation.parity.agentPageCount', { count: page.items.length })}</p>}
        </header>
        <div className="grid gap-3 rounded-xl border border-border bg-background-secondary p-3.5"
          style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))' }}>
          <label className={filterLabel}>{labels.platform}
            <select className={selectClass} value={filters.platform} onChange={event => changeFilters({ platform: event.target.value })}>
              <option value="all">{all}</option>
              {platforms.map(item => <option key={item} value={item}>{platformLabel(item)}</option>)}
            </select>
          </label>
          <label className={filterLabel}>{labels.time}
            <select className={selectClass} value={filters.time} onChange={event => {
              const next = event.target.value as TimeRange;
              if (next === 'exact') showRange();
              else changeFilters({ time: next, from: '', to: '' });
            }}>
              {timeOptions.map(([id, key]) => <option key={id} value={id}>{translate(key)}</option>)}
            </select>
          </label>
          {filters.time === 'exact' && <Button type="button" variant="outline" className="h-9 self-end rounded-[10px]" onClick={showRange}>{translate('nav.editExactTime')}</Button>}
          <label className={filterLabel}>{labels.agentType}
            <select className={selectClass} value={filters.agentType} onChange={event => changeFilters({ agentType: event.target.value })}>
              <option value="all">{all}</option><option value="main">{translate('nav.mainAgent')}</option><option value="subagent">{translate('nav.subAgent')}</option>
            </select>
          </label>
          <div className={filterLabel}>
            <div className="flex items-center gap-1">
              <label htmlFor={ownershipSelectId}>{labels.ownership}</label>
              <span className="group relative inline-flex">
                <button type="button" className="cursor-help rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                  aria-label={labels.ownership} aria-describedby={ownershipHelpId}>
                  <CircleHelp size={12} aria-hidden />
                </button>
                <span role="tooltip" id={ownershipHelpId}
                  className="invisible absolute top-full start-0 z-10 mt-1.5 grid w-[min(280px,75vw)] gap-1.5 rounded-md border border-border bg-card p-3 text-xs font-normal text-foreground-muted shadow-md group-hover:visible group-focus-within:visible">
                  <span><strong className="text-foreground">{translate('nav.userAgent')}</strong> {translate('nav.filterAgentOwnershipTooltipUser')}</span>
                  <span><strong className="text-foreground">{translate('nav.systemAgent')}</strong> {translate('nav.filterAgentOwnershipTooltipSystem')}</span>
                </span>
              </span>
            </div>
            <select id={ownershipSelectId} className={selectClass} value={filters.ownership} onChange={event => changeFilters({ ownership: event.target.value })}>
              <option value="all">{all}</option><option value="system">{translate('nav.systemAgent')}</option><option value="user">{translate('nav.userAgent')}</option>
            </select>
          </div>
          <label className={filterLabel}>{labels.sort}
            <select className={selectClass} value={filters.sort} onChange={event => changeFilters({ sort: event.target.value as SelectedAgentFilters['sort'] })}>
              {sortable.map(([key, label]) => <option key={key} value={key}>{translate(label)}</option>)}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-foreground-secondary">{translate('nav.activeFiltersLabel')}</span>
          {chips.filter(chip => chip.visible).map(({ key, label, clear }) =>
            <Button key={key} variant="outline" size="sm" className="h-7 gap-1.5 rounded-full border-primary-border bg-primary-subtle text-xs font-semibold text-primary"
              onClick={() => changeFilters(clear)}>{labels[key]}: {label}<X size={12} aria-hidden /></Button>)}
          {showReset && <Button variant="ghost" size="sm" className="ml-auto" onClick={() => changeFilters(defaults)}>{translate('nav.clearFilters')}</Button>}
        </div>
      {listError !== undefined && <div role="alert" className="mb-3 space-y-2 rounded-md border border-border p-4">
        <p className="break-words text-sm text-error">{errorMessage(listError)}</p>
        {listError instanceof ApiRequestError && listError.status === 401 &&
          <Link href={'/login?' + new URLSearchParams({ returnTo: agentOverviewPath(filters) })} className="text-sm text-primary hover:underline">{translate('observation.agent-overview.connect-to-project')}</Link>}
      </div>}
      {deleted && <p role="status" className="mb-3 text-sm">{deleted}</p>}
      {!page && listError === undefined && <p role="status" className="text-sm text-foreground-muted">{translate('observation.agent-overview.loading-agents')}</p>}
      {page?.items.length === 0 && <p className="rounded-lg border border-dashed border-border bg-background-secondary p-6 text-center text-xs text-foreground-secondary">{translate('nav.noAgentsFiltered')}</p>}
      {target && <dialog ref={deleteDialog} role="alertdialog" closedby={deleting ? 'none' : 'any'}
        aria-labelledby="agent-delete-title" aria-describedby="agent-delete-description" aria-busy={deleting || undefined}
        onCancel={event => {
          event.preventDefault();
          dismissDelete();
        }}
        onClose={event => { if (!event.currentTarget.open) setTarget(undefined); }}
        className="m-auto max-h-[calc(100dvh-40px)] w-[calc(100%-40px)] max-w-[400px] overflow-y-auto overscroll-contain rounded-2xl border border-border bg-background p-6 text-foreground shadow-2xl backdrop:bg-black/45">
        <h2 id="agent-delete-title" className="mb-4 text-lg font-semibold">{translate('observation.agent-overview.delete-agent')}</h2>
        <p id="agent-delete-description" className="mb-5 break-words text-sm text-foreground-secondary">
          {translate('observation.agent-overview.confirm-delete')} <strong className="text-foreground">{target.name}</strong>
          {translate(target.agentType === 'subagent' ? 'observation.agent-overview.delete-subagent-branches' : 'observation.agent-overview.its-linked-traces-will-also-be-permanently')}
        </p>
        {deleteError !== undefined && <p role="alert" className="mb-4 break-words rounded-lg bg-error-subtle p-2.5 text-[13px] text-error">{errorMessage(deleteError)}</p>}
        <div className="flex justify-end gap-2.5">
          <Button type="button" variant="outline" autoFocus disabled={deleting} onClick={dismissDelete}>
            {translate('observation.agent-overview.cancel')}
          </Button>
          <Button type="button" variant="destructive" disabled={deleting} onClick={() => void removeAgent()}>
            {deleting && <Loader2 className="size-3.5 animate-spin" aria-hidden />}
            {translate(deleting ? 'observation.agent-overview.deleting' : 'observation.agent-overview.confirm-delete-2')}
          </Button>
        </div>
      </dialog>}
      {page && page.items.length > 0 && <ul className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))' }}>
        {page.items.map(item => {
          const Icon = item.agentType === 'subagent' ? Network : item.agentOwnership === 'system' ? Users : Database;
          return <li key={item.id} className="group flex h-full min-w-0 flex-col rounded-lg border border-border bg-card p-4 text-sm transition-[border-color,box-shadow] hover:border-primary hover:shadow-sm">
            <div className="flex items-start gap-3">
              <span className={`grid size-9 shrink-0 place-items-center rounded-lg ${item.agentType === 'subagent' ? 'bg-warning-subtle text-warning'
                : item.agentOwnership === 'system' ? 'bg-primary-subtle text-primary' : 'bg-success-subtle text-success'}`}><Icon size={15} /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-foreground-muted">
                  <h3 className="max-w-40 truncate text-[13px] font-semibold text-foreground" title={item.name}>{item.name}</h3>
                  <span className={item.agentOwnership === 'system'
                    ? 'rounded-sm bg-primary-subtle px-1.5 font-semibold text-primary'
                    : 'rounded-sm bg-background-secondary px-1.5 font-semibold text-foreground-secondary'}>{translate(item.agentOwnership === 'system' ? 'nav.systemAgent' : 'nav.userAgent')}</span>
                  <span className="rounded-sm border border-border px-1.5">{translate(item.agentType === 'main' ? 'nav.mainAgent' : 'nav.subAgent')}</span>
                  <span className="rounded-sm border border-border px-1.5">{item.platform}</span>
                </div>
              </div>
              {item.agentOwnership === 'user' && <Button variant="ghost" size="icon" disabled={deleting} className="size-6 text-foreground-muted opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => { setTarget(item); setDeleteError(undefined); }}
                aria-label={translate('observation.agent-overview.delete') + item.name}><Trash2 size={13} /></Button>}
            </div>
            {item.description && <p className="mt-1 break-words text-foreground-muted">{item.description}</p>}
            <dl className="mt-3 grid grid-cols-2 gap-3.5 border-t border-border pt-3 text-xs">
              <div className="space-y-1"><dt className="text-[9px] font-medium tracking-wider text-foreground-muted uppercase">{translate('nav.lastExecuted')}</dt>
                <dd className="text-[13px] leading-none font-bold" title={item.lastExecutedAt ? new Date(item.lastExecutedAt).toLocaleString(localeTag) : undefined}>
                  {item.lastExecutedAt ? relativeExecution(item.lastExecutedAt, localeTag) : translate('observation.agent-overview.none-yet')}</dd></div>
              <div className="space-y-1"><dt className="text-[9px] font-medium tracking-wider text-foreground-muted uppercase">{translate('nav.todayCalls')}</dt>
                <dd className="text-[13px] leading-none font-bold">{item.todayCalls.toLocaleString(localeTag)}</dd></div>
            </dl>
            <div className="min-h-3 flex-1" />
            <div className="mt-2"><AgentEvaluationVersions projectId={projectId} platform={item.platform} name={item.name} /></div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" className="flex-1" asChild>
                <Link href={`/trace?${new URLSearchParams({
                  agentName: item.name, framework: item.platform,
                  ownership: item.agentOwnership, scope: item.agentType === 'main' ? 'main' : 'subagent',
                })}`}>{translate('nav.agentTrace')}</Link>
              </Button>
              <Button size="sm" variant={item.agentType === 'subagent' ? 'outline' : 'secondary'} className="flex-1" asChild>
                <Link href={`/diagnosis?${new URLSearchParams({ agent: item.name, platform: item.platform, ownership: item.agentOwnership })}`}>
                  {translate(item.agentType === 'subagent' ? 'nav.details' : 'nav.diagnosis')}
                </Link>
              </Button>
            </div>
          </li>;
        })}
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
      </section>
    </div>
    <dialog ref={rangeDialog} aria-labelledby="agent-time-heading" aria-describedby="agent-time-description"
      onClose={() => setDraftRange(undefined)}
      onPointerDown={event => { pressedRangeBackdrop.current = event.target === event.currentTarget; }}
      onClick={event => {
        if (pressedRangeBackdrop.current && event.target === event.currentTarget) event.currentTarget.close();
        pressedRangeBackdrop.current = false;
      }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl border border-border bg-card p-0 text-foreground shadow-lg backdrop:bg-foreground/20">
      {draftRange && <form onSubmit={applyRange} className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold" id="agent-time-heading">{translate('nav.exactTimeDialogTitle')}</h2>
            <p className="mt-1 text-xs text-foreground-muted" id="agent-time-description">{translate('nav.exactTimeDialogDescription')}</p>
          </div>
          <Button size="icon" variant="outline" type="button" className="size-7 shrink-0 rounded-full"
            aria-label={translate('common.close')} onClick={() => rangeDialog.current?.close()}><X size={14} aria-hidden /></Button>
        </div>
        <label className="grid gap-1 text-sm">{translate('nav.filterExactStartTime')}
          <Input type="datetime-local" step={1} name="from" defaultValue={draftRange.from} />
        </label>
        <label className="grid gap-1 text-sm">{translate('nav.filterExactEndTime')}
          <Input type="datetime-local" step={1} name="to" defaultValue={draftRange.to} />
        </label>
        {inputError && <p role="alert" className="text-xs text-error">{inputError}</p>}
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="outline" type="button" onClick={() => rangeDialog.current?.close()}>{translate('common.cancel')}</Button>
          <Button size="sm" type="submit">{translate('common.confirm')}</Button>
        </div>
      </form>}
    </dialog>
  </>;
}

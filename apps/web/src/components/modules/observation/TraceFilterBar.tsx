'use client';

import { Check, ChevronDown, ChevronLeft, ChevronRight, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { traceColumns, type TraceClause } from '@/lib/api/modules/observation/trace-clauses';
import { hasTracePageFilters, tracePageFilterParams, traceProductSourceLabel, type TraceFilterOptions, type TracePageFilters } from '@/lib/api/modules/observation/trace-operations';
import type { TraceTag } from '@/lib/api/modules/observation/version-management';
import { clusterTraceTagsByPrefix } from '@/lib/modules/observation/trace-tag-clustering';
import { cn } from '@/lib/shared/utils';
import { TraceClauseEditor, TraceFacetReadState, useTraceFacetValues } from './TraceClauseEditor';

type Choice = readonly [string, string];
const choices = (values: string[] = []): Choice[] => values.map(value => [value, value]);
const publicChoices = (values?: string[]): Choice[] => choices(values).map(([id, label]) => [id, evaluationPublicText(label)]);
const picker = 'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 text-xs @min-[92rem]:gap-1.5 @min-[92rem]:px-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const maxTagFilters = 20;

function TraceQuickFilter({ label, value, options, onChange, showDefault }: {
  label: string; value?: string; options: Choice[]; showDefault?: boolean; onChange: (value: string) => void;
}) {
  const selected = value ?? '';
  const current = options.find(([id]) => id === selected);
  const visibleSelection = current?.[1] ?? evaluationPublicText(selected);
  const available = current ? options : [...options, [selected, visibleSelection] as const];
  return <Dropdown label={label} selected={visibleSelection} showDefault={showDefault} active={selected !== options[0]?.[0]}>
    {close => available.map(([id, text]) => <button key={id} type="button" aria-pressed={id === selected}
      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-background-secondary focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => { onChange(id); close(); }}>
      <span className="grid size-4 shrink-0 place-items-center" aria-hidden>{id === selected && <Check size={14} />}</span>
      <span className="truncate">{text}</span>
    </button>)}
  </Dropdown>;
}

function Dropdown({ label, selected, active, showDefault, children, panelClassName, onClose, onOpen }: {
  label: string; selected: string; active?: boolean; showDefault?: boolean; children: (close: () => void) => ReactNode;
  panelClassName?: string; onClose?: () => void; onOpen?: () => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (!details.current?.contains(event.target as Node)) details.current?.removeAttribute('open');
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  function close() {
    details.current?.removeAttribute('open');
    details.current?.querySelector('summary')?.focus();
  }
  return <details ref={details} className="relative max-w-full" onKeyDown={event => { if (event.key === 'Escape') close(); }}
    onToggle={event => {
      if (!event.currentTarget.open) {
        onClose?.();
        return;
      }
      onOpen?.();
      const content = panel.current;
      if (!content) return;
      content.style.transform = '';
      const offset = Math.min(0, document.documentElement.clientWidth - 8 - content.getBoundingClientRect().right);
      if (offset) content.style.transform = `translateX(${offset}px)`;
    }}>
    <summary title={label + ' · ' + selected} className={cn(picker, 'max-w-full list-none [&::-webkit-details-marker]:hidden', active
      ? 'border-primary-border bg-primary-subtle text-primary' : 'border-border bg-card text-foreground hover:bg-background-secondary')}>
      <span className={cn('shrink-0 font-medium', !active && 'text-foreground-muted')}>{label}</span>
      <span className={cn('max-w-56 truncate', !active && !showDefault && '@max-[92rem]:sr-only')}>{selected}</span>
      <ChevronDown size={12} className="shrink-0 text-foreground-muted" aria-hidden />
    </summary>
    <div ref={panel} className={cn('absolute z-30 mt-1 max-h-[min(50vh,24rem)] min-w-40 max-w-[calc(100vw-1rem)] space-y-1 overflow-auto rounded-md border border-border bg-card p-1 shadow-sm', panelClassName)}>
      {children(close)}
    </div>
  </details>;
}

function localDate(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return '';
  return new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}

function TraceTimePicker({ filters, onChange }: { filters: TracePageFilters; onChange: (changes: TracePageFilters) => void }) {
  const { t } = useI18n();
  const options: Choice[] = [
    ['', t('common.allTime')], ['7d', t('nav.last7Days')], ['24h', t('nav.last24Hours')],
    ['1h', t('nav.last1Hour')], ['30m', t('nav.last30Min')],
  ];
  const [editing, setEditing] = useState(false);
  const [range, setRange] = useState({ from: '', to: '' });
  const [error, setError] = useState<unknown>();
  const custom = !!(filters.timeFrom || filters.timeTo);
  const any = t('nav.filterDefaultOption');
  const selected = custom ? [filters.timeFrom, filters.timeTo].map(value => localDate(value).replace('T', ' ') || any).join(' ～ ')
    : options.find(([id]) => id === (filters.time ?? ''))?.[1] ?? options[0][1];
  function editRange() {
    setRange({ from: localDate(filters.timeFrom), to: localDate(filters.timeTo) });
    setError(undefined);
    setEditing(true);
  }
  return <Dropdown label={t('tracePage.filterTime')} selected={selected} active={custom || Boolean(filters.time)}
    panelClassName="w-72 p-2" onOpen={() => { if (custom) editRange(); }} onClose={() => setEditing(false)}>
    {close => <>
      {options.map(([value, label]) => <button key={value} type="button" aria-pressed={!custom && value === (filters.time ?? '')}
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-background-secondary"
        onClick={() => { onChange({ time: value, timeFrom: undefined, timeTo: undefined }); setEditing(false); close(); }}>
        <span className="size-4 shrink-0" aria-hidden>{!custom && value === (filters.time ?? '') && <Check size={14} />}</span>
        {label}
      </button>)}
      <button type="button" aria-expanded={editing}
        className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-background-secondary"
        onClick={() => { if (!editing) editRange(); }}>
        <span className="size-4 shrink-0" aria-hidden>{custom && <Check size={14} />}</span>
        {t('traceFilter.customTime')}
      </button>
      {editing && <form className="grid gap-3 border-t border-border px-2 pt-3" onChange={() => setError(undefined)} onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const from = String(form.get('from') ?? '');
        const to = String(form.get('to') ?? '');
        try {
          if (!from && !to) { setError('WEB_TRACE_TIME_REQUIRED'); return; }
          const params = tracePageFilterParams({ time: 'custom', timeFrom: from, timeTo: to });
          onChange({ time: 'custom', timeFrom: params.get('timeFrom') ?? undefined, timeTo: params.get('timeTo') ?? undefined });
          setEditing(false);
          close();
        } catch (failure) { setError(failure); }
      }}>
        <p className="text-xs text-foreground-muted">{t('traceFilter.localTimeZone', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}</p>
        <label className="grid gap-1 text-xs">{t('traceFilter.startTimeOptional')}
          <Input type="datetime-local" step={1} name="from" defaultValue={range.from} aria-invalid={error !== undefined} />
        </label>
        <label className="grid gap-1 text-xs">{t('traceFilter.endTimeOptional')}
          <Input type="datetime-local" step={1} name="to" defaultValue={range.to} aria-invalid={error !== undefined} />
        </label>
        {error !== undefined && <p role="alert" className="text-xs text-error">
          {error === 'WEB_TRACE_TIME_REQUIRED' ? `${t('traceFilter.timeRequired')} [WEB_TRACE_TIME_REQUIRED]` : errorMessage(error)}
        </p>}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => { setEditing(false); close(); }}>{t('common.cancel')}</Button>
          <Button type="submit" size="sm">{t('traceFilter.apply')}</Button>
        </div>
      </form>}
    </>}
  </Dropdown>;
}

function TraceTagFilter({ tags, tagIds, onChange }: { tags: TraceTag[]; tagIds?: string; onChange: (change: TracePageFilters) => void }) {
  const { t, localeTag } = useI18n();
  const [search, setSearch] = useState('');
  const selectedIds = [...new Set(tagIds?.split(',').map(id => id.trim()).filter(Boolean))];
  const firstTag = selectedIds.map(id => tags.find(tag => tag.id === id)).find(Boolean);
  const summary = selectedIds.length === 0 ? t('traceFilter.tagAll') : firstTag
    ? firstTag.name + (selectedIds.length > 1 ? ` +${selectedIds.length - 1}` : '')
    : t('traceFilter.tagSelected', { count: selectedIds.length });
  const query = search.trim().toLocaleLowerCase(localeTag);
  const visible = tags.filter(tag => tag.name.toLocaleLowerCase(localeTag).includes(query));

  return <Dropdown label={t('tracePage.filterUserTag')} selected={summary} active={selectedIds.length > 0} onClose={() => setSearch('')}
    panelClassName="w-[32rem] min-w-0 max-w-[calc(100dvw-1rem)] space-y-0 p-0">
    {() => <>
      <div className="space-y-2 border-b border-border p-2">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-foreground-muted">
          <span>{t('traceFilter.tagMatchAll', { count: maxTagFilters })}</span>
          {!!selectedIds.length && <button type="button" className="text-primary hover:underline" onClick={() => onChange({ tagIds: undefined })}>
            {t('nav.clearFilters')}
          </button>}
        </div>
        <Input type="search" aria-label={t('traceFilter.tagSearch')} placeholder={t('traceFilter.tagSearch')}
          value={search} onChange={event => setSearch(event.target.value)} className="h-8 text-xs" />
      </div>
      <div className="max-h-[min(20rem,50dvh)] overflow-y-auto overscroll-contain p-1">
        {(['version', 'business'] as const).map(kind => {
          const groups = clusterTraceTagsByPrefix(visible.filter(tag => tag.kind === kind), localeTag);
          return <section key={kind} className="space-y-1 border-b border-border py-1 last:border-b-0">
            <p className="px-2 text-xs font-semibold text-foreground">
              {t(kind === 'version' ? 'traceFilter.versionTags' : 'traceFilter.businessTags')}
            </p>
            {groups.length === 0 && <p className="px-2 py-1 text-xs text-foreground-muted">
              {t(kind === 'version' ? 'traceFilter.noMatchingVersionTags' : 'traceFilter.noMatchingBusinessTags')}
            </p>}
            {groups.map(group => {
              const prefix = group.prefix ?? t('observation.version-management.ungrouped');
              return <div key={group.key} className="flex items-start gap-3 px-2 py-1">
                <span title={prefix} className="w-16 shrink-0 truncate pt-1.5 text-xs text-foreground-muted">{prefix}</span>
                <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                  {group.tags.map(tag => {
                    const selected = selectedIds.includes(tag.id);
                    return <button key={tag.id} type="button" aria-pressed={selected} disabled={!selected && selectedIds.length >= maxTagFilters}
                      title={tag.name} className={cn('inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs hover:bg-background-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                        selected && 'border-primary-border bg-primary-subtle text-primary')}
                      onClick={() => {
                        const next = selected ? selectedIds.filter(id => id !== tag.id) : [...selectedIds, tag.id];
                        onChange({ tagIds: next.length ? next.join(',') : undefined });
                      }}>
                      {selected ? <Check size={14} className="shrink-0" aria-hidden /> :
                        <span className="size-1.5 shrink-0 rounded-sm" style={{ backgroundColor: tag.color }} aria-hidden />}
                      <span className="truncate">{tag.name}</span>
                      <span className="shrink-0 tabular-nums text-foreground-muted">{tag.usageCount || 0}</span>
                    </button>;
                  })}
                </div>
              </div>;
            })}
          </section>;
        })}
      </div>
      <div className="border-t border-border px-3 py-2">
        <Link href="/version-management" className="text-xs text-primary hover:underline">{t('web.pages.manageTags')}</Link>
      </div>
    </>}
  </Dropdown>;
}

const sidebarColumns = ['skill', 'subagentType', 'model', 'latency', 'tokens', 'cost', 'answerScore', 'isAnswerCorrect'];

function SidebarFacet({ projectId, column, current, onSet }: {
  projectId: string; column: 'skill' | 'subagentType'; current: TraceClause[]; onSet: (clauses: TraceClause[]) => void;
}) {
  const { t } = useI18n();
  const facet = useTraceFacetValues(projectId, column);
  const applied = current.find(clause => clause.operator === 'any of')?.value;
  const selected = Array.isArray(applied) ? applied : [];
  const choices = new Map<string, number | undefined>(facet.result?.data?.map(item => [item.value, item.count]));
  for (const value of selected) {
    if (!choices.has(value)) choices.set(value, undefined);
  }
  return <>
    <TraceFacetReadState {...facet} />
    {choices.size > 0 ? <ul className="max-h-48 overflow-auto">
      {[...choices].map(([value, count]) => <li key={value}>
        <label className="flex w-full cursor-pointer items-center justify-between gap-2 rounded px-1 py-1 text-left text-sm hover:bg-background-secondary">
          <span className="flex min-w-0 items-center gap-2">
            <input type="checkbox" className="shrink-0 accent-primary" checked={selected.includes(value)} onChange={event => {
              const values = event.target.checked ? [...selected, value] : selected.filter(item => item !== value);
              onSet(values.length ? [{ column, operator: 'any of', value: values }] : []);
            }} />
            <span className="truncate">{value}</span>
          </span>
          {count !== undefined && <span className="shrink-0 text-xs tabular-nums text-foreground-muted">{count}</span>}
        </label>
      </li>)}
    </ul> : facet.result?.data && <p className="text-xs text-foreground-muted">{t('traceFilter.noCandidates')}</p>}
  </>;
}

export function TraceFilterSidebar({ projectId, clauses, onChange }: {
  projectId: string; clauses: TraceClause[]; onChange: (clauses: TraceClause[]) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(() => new Set(['skill', 'model', 'latency']));
  return <div className="divide-y divide-card-border">
    {sidebarColumns.map(column => {
      const field = traceColumns.find(entry => entry[0] === column)!;
      const [, label, type] = field;
      const current = clauses.filter(clause => clause.column === column);
      const otherFields = clauses.filter(clause => clause.column !== column);
      const labelText = t(label);
      const unit = column === 'latency' ? 'ms' : column === 'cost' ? '$' : undefined;
      const inputFor = (operator: string, description: string, numeric = false) => {
        const clause = current.find(item => item.operator === operator);
        const value = String(clause?.value ?? '');
        return <Input key={operator + value} type={numeric ? 'number' : 'text'} step={numeric ? 'any' : undefined}
          className="h-7 min-w-0 px-2 text-xs" defaultValue={value} placeholder={description} aria-label={labelText + ' ' + description}
          maxLength={300} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
          onBlur={event => {
            const next = event.currentTarget.value.trim();
            if (next === value || !event.currentTarget.validity.valid) return;
            const updated = next ? { column, operator, value: numeric ? Number(next) : next } : undefined;
            const replacement = numeric ? ['>=', '<='].flatMap(bound => {
              const clause = bound === operator ? updated : current.find(item => item.operator === bound);
              return clause ? [clause] : [];
            }) : updated ? [updated] : [];
            onChange([...otherFields, ...replacement]);
          }} />;
      };
      return <details key={column} open={expanded.has(column)} className="group py-2" onToggle={event => {
        const open = event.currentTarget.open;
        setExpanded(current => {
          if (current.has(column) === open) return current;
          const next = new Set(current);
          if (open) next.add(column); else next.delete(column);
          return next;
        });
      }}>
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-1 text-left [&::-webkit-details-marker]:hidden">
          <ChevronRight className="size-3.5 shrink-0 text-foreground-muted group-open:rotate-90" aria-hidden />
          <span className="shrink-0 text-sm font-medium">{labelText}</span>
          <span className="truncate font-mono text-[11px] text-foreground-muted">{column}</span>
          {!!current.length && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-primary" aria-label={t('traceFilter.activeField')} />}
        </summary>
        <div className="mt-1.5 px-1">
          {type === 'number' ? <div className="flex items-center gap-1.5">
            {inputFor('>=', unit ? t('traceFilter.minimumWithUnit', { unit }) : t('traceFilter.minimum'), true)}
            <span className="text-foreground-muted" aria-hidden>–</span>
            {inputFor('<=', unit ? t('traceFilter.maximumWithUnit', { unit }) : t('traceFilter.maximum'), true)}
          </div> : type === 'text' ? inputFor('contains', t('traceFilter.operator.contains'))
            : type === 'boolean' ? <div className="flex gap-1 rounded border border-input p-0.5">
              {[undefined, true, false].map(value => {
                const selected = current.find(item => item.operator === '=')?.value === value;
                return <Button key={String(value)} type="button" size="sm" variant={selected ? 'default' : 'ghost'}
                  className="h-6 flex-1 px-1 text-xs" aria-pressed={selected}
                  onClick={() => onChange(value === undefined ? otherFields : [...otherFields, { column, operator: '=', value }])}>
                  {t(value === undefined ? 'common.all' : 'observation.trace-clause-editor.' + (value ? 'yes' : 'no'))}
                </Button>;
              })}
            </div> : expanded.has(column) && (column === 'skill' || column === 'subagentType') &&
              <SidebarFacet projectId={projectId} column={column} current={current} onSet={next => onChange([...otherFields, ...next])} />}
        </div>
      </details>;
    })}
  </div>;
}

export function TraceFilterBar({ projectId, filters, clauses, choices: available, tags, showFilters, onToggle, onChange, onAdd, onRemove, onRefresh, onReset }: {
  projectId: string; filters: TracePageFilters; clauses: TraceClause[]; choices?: TraceFilterOptions; tags: TraceTag[]; showFilters: boolean;
  onToggle: () => void; onChange: (change: TracePageFilters) => void; onAdd: (clause: TraceClause) => void;
  onRemove: (index: number) => void; onRefresh: () => void; onReset: () => void;
}) {
  const { t, localeTag } = useI18n();
  const panel = useId();
  const searchArea = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<typeof traceColumns[number]>();
  const applied = filters.query ?? '';
  const [search, setSearch] = useState(applied);
  const fieldQuery = search.trim().toLocaleLowerCase(localeTag);
  const matches = traceColumns.filter(([column, label]) =>
    [t(label), column].some(text => text.toLocaleLowerCase(localeTag).includes(fieldQuery)));

  function closeFields() {
    setOpen(false);
    setField(undefined);
  }

  useEffect(() => { setSearch(applied); }, [applied]);
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      if (!searchArea.current?.contains(event.target as Node)) closeFields();
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  useEffect(() => {
    if (search.trim() === applied) return;
    const timer = window.setTimeout(() => onChange({ query: search.trim() }), 300);
    return () => window.clearTimeout(timer);
  }, [search, applied, onChange]);

  const all: Choice = ['', t('common.all')];
  const quick = (name: keyof TracePageFilters, label: string, values: Choice[]) =>
    <TraceQuickFilter label={label} showDefault={name === 'scope'} value={name === 'ownership' ? filters.ownership ?? 'user' : name === 'scope' && (filters.scope === 'main' || filters.scope === 'root') ? '' : filters[name]} options={values} onChange={value => onChange({ [name]: value || undefined })} />;
  const showReset = hasTracePageFilters(filters);
  return <>
    <div ref={searchArea} className="relative mb-3" onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeFields();
        input.current?.blur();
      }
    }}>
      <div className="flex min-h-9 cursor-text flex-wrap items-center gap-1.5 rounded-md border border-input bg-transparent px-2.5 py-1.5 focus-within:ring-1 focus-within:ring-ring"
        onClick={event => { if (event.target === event.currentTarget) input.current?.focus(); }}>
        <Search size={16} className="shrink-0 text-foreground-muted" aria-hidden />
        {clauses.map(({ column, operator, value }, index) => <span key={index} className="inline-flex items-center gap-1 rounded bg-background-secondary px-2 py-0.5 text-xs">
          {t(traceColumns.find(field => field[0] === column)?.[1] ?? column)} {t('traceFilter.operator.' + operator)} {
            typeof value === 'boolean' ? t('observation.trace-clause-editor.' + (value ? 'yes' : 'no')) : Array.isArray(value) ? value.join(', ') : value}
          <button type="button" className="rounded p-0.5 hover:bg-background" aria-label={t('observation.trace-clause-editor.remove')}
            onClick={() => onRemove(index)}><X size={12} aria-hidden /></button>
        </span>)}
        <input ref={input} type="search" value={search} maxLength={300} onChange={event => { setSearch(event.target.value); setField(undefined); }}
          onFocus={() => setOpen(true)}
          onKeyDown={event => {
            if (event.key === 'Enter') { if (search.trim() !== applied) onChange({ query: search.trim() }); closeFields(); }
          }}
          className="h-6 min-w-[10rem] flex-1 border-0! bg-transparent! p-0! text-sm! leading-6! shadow-none! outline-none"
          aria-label={t('traceFilter.searchLabel')} aria-controls={open ? panel : undefined}
          placeholder={t(clauses.length ? 'traceFilter.searchMore' : 'traceFilter.searchPlaceholder')} />
      </div>
      {open && <div id={panel} className="absolute left-0 top-full z-40 mt-1 w-full max-w-md rounded-md border border-card-border bg-card shadow-sm">
        {field ? <>
          <div className="flex items-center gap-1 border-b border-border p-2">
            <button type="button" aria-label={t('traceFilter.backToFields')} className="rounded p-1 hover:bg-background-secondary"
              onClick={() => setField(undefined)}><ChevronLeft size={16} aria-hidden /></button>
            <span className="text-sm font-medium">{t(field[1])}</span>
          </div>
          <div className="p-2"><TraceClauseEditor key={field[0]} projectId={projectId} field={field} options={available}
            onAdd={clause => { onAdd(clause); setField(undefined); input.current?.focus(); }} /></div>
        </> : <div className="py-1">
          {fieldQuery && <button type="button" className="flex w-full items-center gap-2 border-b border-card-border px-3 py-2 text-left text-xs text-foreground-muted hover:bg-background-secondary"
            onClick={() => { if (search.trim() !== applied) onChange({ query: search.trim() }); closeFields(); }}>
            <Search size={14} aria-hidden />{t('traceFilter.fuzzySearch', { query: search.trim() })}
          </button>}
          <div className="px-3 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-foreground-muted uppercase">{t('traceFilter.fieldList')}</div>
          <ul className="max-h-64 overflow-auto pb-1">
            {matches.map(option => <li key={option[0]}>
              <button type="button" className="flex w-full items-center gap-3 px-3 py-1.5 text-left text-sm hover:bg-background-secondary"
                onClick={() => {
                  setSearch('');
                  if (applied) onChange({ query: undefined });
                  setField(option);
                }}>
                <Search size={16} className="shrink-0 text-foreground-muted" aria-hidden />
                <span className="font-medium">{t(option[1])}</span><span className="truncate font-mono text-xs text-foreground-muted">{option[0]}</span>
              </button>
            </li>)}
            {!matches.length && <li className="px-3 py-2 text-xs text-foreground-muted">{t('traceFilter.noMatchingFields')}</li>}
          </ul>
        </div>}
      </div>}
    </div>
    <div className="@container relative mb-2 flex items-start gap-1.5 has-[details[open]]:z-30">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 @min-[92rem]:gap-2">
        <Button type="button" size="sm" variant="outline" className="h-7 gap-1.5 text-xs" aria-expanded={showFilters}
          aria-controls="trace-filters" onClick={onToggle}>
          <SlidersHorizontal size={14} aria-hidden />{t(showFilters ? 'traceFilter.hide' : 'traceFilter.show')}
        </Button>
        <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
        {quick('ownership', t('nav.filterAgentOwnership'), [['all', t('nav.allOwnership')], ['user', t('nav.userAgent')], ['system', t('nav.systemAgent')]])}
        {quick('status', t('tracePage.filterStatus'), [all, ['running', t('tracePage.statusRunning')], ['success', t('tracePage.statusSuccess')],
          ['failed', t('tracePage.statusFailed')], ['interrupted', t('observation.trace-search.interrupted')], ['timed_out', t('tracePage.statusTimedOut')]])}
        {quick('anomaly', t('traceFilter.reliability'), [all, ['abnormal', t('traceFilter.abnormal')],
          ['detecting', t('observation.trace-search.detecting')], ['normal', t('observation.trace-search.no-anomalies')]])}
        <TraceTimePicker filters={filters} onChange={onChange} />
        {quick('framework', t('tracePage.filterFramework'), [all, ...publicChoices(available?.frameworks)])}
        {quick('sourceKind', t('traceFilter.productSource'), [all, ...choices(available?.sources).map(([id, text]) => [id, traceProductSourceLabel(id) ?? text] as const)])}
        <TraceTagFilter tags={tags} tagIds={filters.tagIds} onChange={onChange} />
        {available?.users && quick('traceUser', t('tracePage.filterUser'), [['', t('tracePage.filterUserAll')], ...choices(available.users)])}
        {quick('agentName', t('tracePage.filterAgent'), [['', t('tracePage.filterAgentAll')], ...publicChoices(available?.agents)])}
        {quick('scope', t('traceFilter.scope'), [['', t('traceFilter.rootOnly')], ['subagent', t('traceFilter.childOnly')], ['all', t('traceFilter.rootAndChild')]])}
      </div>
      {showReset && <Button type="button" size="sm" variant="ghost" className="h-7 shrink-0 gap-1 text-xs text-foreground-muted"
        onClick={() => { setSearch(''); closeFields(); onReset(); }}><X size={12} aria-hidden />{t('tracePage.resetFilters')}</Button>}
      <Button type="button" size="icon" variant="ghost" className="size-7 shrink-0" aria-label={t('observation.trace-workspace.refresh')} onClick={onRefresh}>
        <RefreshCw size={14} aria-hidden />
      </Button>
    </div>
  </>;
}

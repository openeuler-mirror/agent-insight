'use client';

import { ChevronDown, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, buttonVariants } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import type { TraceTag } from '@/lib/api/modules/observation/version-management';
import { experimentTracePeriod, experimentTracePeriods, type ExperimentTraceFilters } from '@/lib/modules/evaluation/experiment-trace-source';
import { cn } from '@/lib/shared/utils';
import { useI18n } from '@/i18n/provider';

const prefix = 'evaluation.experimentTraceSource.';
const maxTags = 20;
const trigger = cn(buttonVariants({ variant: 'outline', size: 'sm' }),
  'max-w-56 cursor-pointer list-none text-xs [&::-webkit-details-marker]:hidden');
const panel = 'absolute z-20 mt-1 max-h-[min(65vh,25rem)] max-w-[calc(100vw-2rem)] overflow-auto rounded-lg border border-border bg-card p-2 shadow-md';

function localDate(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function closeMenu(menu: HTMLDetailsElement | null) {
  menu?.removeAttribute('open');
  menu?.querySelector('summary')?.focus();
}

function fitMenu(menu: HTMLDetailsElement) {
  const content = menu.querySelector('div');
  if (!menu.open || !content) return;
  content.style.transform = '';
  const { left, right } = content.getBoundingClientRect();
  const shift = Math.max(8 - left, 0) + Math.min(document.documentElement.clientWidth - 8 - right, 0);
  if (shift) content.style.transform = `translateX(${shift}px)`;
}

export function ExperimentTraceFilter({ filters, tags, total, watch, onApply }: {
  filters?: ExperimentTraceFilters;
  tags: readonly TraceTag[];
  total?: number;
  watch: boolean;
  onApply: (filters: ExperimentTraceFilters | undefined) => void;
}) {
  const { t, localeTag } = useI18n();
  const [draft, setDraft] = useState(filters?.query ?? '');
  const [from, setFrom] = useState(() => localDate(new Date(filters?.timeFrom ?? experimentTracePeriod('7d').timeFrom)));
  const [to, setTo] = useState(() => localDate(filters?.timeTo ? new Date(filters.timeTo) : undefined));
  const time = useRef<HTMLDetailsElement>(null);
  const tagsMenu = useRef<HTMLDetailsElement>(null);
  const selected = new Set(filters?.tagIds?.split(',') ?? []);
  const selectedTags = tags.filter(tag => selected.has(tag.id));
  const canApplyDates = !!from && !!to && Date.parse(from) < Date.parse(to);
  const periods = experimentTracePeriods.map(([key, count, unit]) => ({ key, label: t(prefix + unit, { count }) }));
  const timeLabel = filters?.period === 'custom' ? t(prefix + 'customTime')
    : periods.find(period => period.key === filters?.period)?.label ?? t('observation.trace-search.all-time');
  const tagLabel = selectedTags.length ? t(prefix + 'selectedTags', { name: selectedTags[0].name,
    more: selectedTags.length > 1 ? ` +${selectedTags.length - 1}` : '' }) : t('tracePage.filterUserTag');

  useEffect(() => {
    if (draft.trim() === (filters?.query ?? '')) return;
    const timeout = window.setTimeout(() => onApply({ ...filters, query: draft.trim() || undefined }), 300);
    return () => window.clearTimeout(timeout);
  }, [draft, filters, onApply]);

  useEffect(() => {
    function dismiss(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      for (const menu of [time.current, tagsMenu.current]) {
        if (!menu?.contains(target)) menu?.removeAttribute('open');
      }
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);

  function applyPeriod(period?: (typeof experimentTracePeriods)[number][0]) {
    onApply({ ...filters, period: undefined, timeFrom: undefined, timeTo: undefined,
      ...(period && experimentTracePeriod(period)) });
    closeMenu(time.current);
  }

  function toggleTag(id: string) {
    if (selected.has(id)) selected.delete(id);
    else if (selected.size < maxTags) selected.add(id);
    onApply({ ...filters, tagIds: [...selected].join(',') || undefined });
  }

  return <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background-secondary px-3.5 py-2.5">
    <div className="relative min-w-40 max-w-[440px] flex-[1_1_280px]">
      <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-foreground-muted" aria-hidden />
      <Input type="search" className="h-8 bg-card text-xs [&::-webkit-search-cancel-button]:hidden" maxLength={200}
        style={{ paddingInline: '2.25rem' }}
        value={draft} placeholder={t(prefix + 'search')} aria-label={t(prefix + 'search')}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') {
          event.preventDefault();
          onApply({ ...filters, query: draft.trim() || undefined });
        } }} />
      {draft && <button type="button" className="absolute inset-y-0 right-2 grid place-items-center text-foreground-muted hover:text-foreground"
        aria-label={t(prefix + 'clearSearch')} onClick={() => { setDraft(''); onApply({ ...filters, query: undefined }); }}>
        <X className="size-4" aria-hidden />
      </button>}
    </div>
    <details ref={time} className="relative shrink-0" onToggle={event => fitMenu(event.currentTarget)} onKeyDown={event => { if (event.key === 'Escape') closeMenu(time.current); }}>
      <summary className={trigger}>{timeLabel}<ChevronDown className="size-3.5" aria-hidden /></summary>
      <div className={cn(panel, 'w-80')}>
        <div className="max-h-[230px] overflow-y-auto">
          {[{ key: undefined, label: t('observation.trace-search.all-time') }, ...periods].map(({ key, label }) =>
            <button key={key ?? 'all'} type="button" aria-pressed={filters?.period === key}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-background-secondary aria-pressed:bg-primary-subtle aria-pressed:text-primary"
              onClick={() => applyPeriod(key)}>
              <span className="w-8 text-[11px] text-foreground-muted" aria-hidden>{key ?? '∞'}</span>{label}
            </button>)}
        </div>
        <div className="mt-2 space-y-2 border-t border-border pt-2 text-xs">
          <p className="font-semibold">{t(prefix + 'customTime')}</p>
          <label className="grid gap-1">{t('observation.trace-search.start-time')}
            <Input type="datetime-local" className="h-8" value={from} onChange={event => setFrom(event.target.value)} />
          </label>
          <label className="grid gap-1">{t('observation.trace-search.end-time')}
            <Input type="datetime-local" className="h-8" value={to} onChange={event => setTo(event.target.value)} />
          </label>
          <Button type="button" size="sm" className="w-full" disabled={!canApplyDates} onClick={() => {
            if (!canApplyDates) return;
            onApply({ ...filters, period: 'custom', timeFrom: new Date(from).toISOString(), timeTo: new Date(to).toISOString() });
            closeMenu(time.current);
          }}>{t(prefix + 'applyTime')}</Button>
        </div>
      </div>
    </details>
    <details ref={tagsMenu} className="relative shrink-0" onToggle={event => fitMenu(event.currentTarget)} onKeyDown={event => { if (event.key === 'Escape') closeMenu(tagsMenu.current); }}>
      <summary className={trigger}><span className="truncate">{tagLabel}</span><ChevronDown className="size-3.5" aria-hidden /></summary>
      <div className={cn(panel, 'right-0 w-72 space-y-2 text-xs')}>
        <p className="px-1 text-foreground-muted">{t(prefix + 'tagSelectionRule', { limit: maxTags })}</p>
        {(['version', 'business'] as const).map(kind => {
          const items = tags.filter(tag => tag.kind === kind);
          return <fieldset key={kind} className="space-y-1 border-t border-border p-1">
            <legend className="font-medium">{t('observation.trace-search.' + kind)}</legend>
            {items.length === 0 && <p className="text-foreground-muted">{t(prefix + (kind === 'version' ? 'noVersionTags' : 'noBusinessTags'))}</p>}
            {items.map(tag => <label key={tag.id} className="flex cursor-pointer items-center gap-2 rounded p-1 hover:bg-background-secondary">
              <input type="checkbox" className="accent-primary" checked={selected.has(tag.id)}
                disabled={!selected.has(tag.id) && selected.size >= maxTags} onChange={() => toggleTag(tag.id)} />
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} aria-hidden />
              <span className="truncate">{tag.name}</span>
            </label>)}
          </fieldset>;
        })}
        {selected.size > 0 && <Button type="button" size="sm" variant="ghost" className="w-full justify-start"
          onClick={() => onApply({ ...filters, tagIds: undefined })}>{t(prefix + 'clearTags')}</Button>}
      </div>
    </details>
    {(draft || filters?.period || selected.size > 0) && <Button type="button" size="sm" variant="ghost"
      onClick={() => { setDraft(''); onApply(undefined); }}>{t('tracePage.resetFilters')}</Button>}
    {total !== undefined && <span className="ml-auto text-xs text-foreground-muted">
      {t(prefix + 'matchCount', { count: total.toLocaleString(localeTag) })}{watch && ` · ${t(prefix + 'watchFilterScope')}`}
    </span>}
  </div>;
}

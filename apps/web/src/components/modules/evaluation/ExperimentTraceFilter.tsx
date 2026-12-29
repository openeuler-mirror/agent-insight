'use client';

import { Check, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { ChoicePopup, ChoiceSearch, ChoiceSelect } from '@/components/shared/ui/choice-select';
import { Input } from '@/components/shared/ui/input';
import { createTraceOperations } from '@/lib/api/modules/observation/trace-operations';
import type { TraceTag } from '@/lib/api/modules/observation/version-management';
import { experimentTracePeriod, experimentTracePeriods, type ExperimentTraceFilters } from '@/lib/modules/evaluation/experiment-trace-source';
import { useI18n } from '@/i18n/provider';

const prefix = 'evaluation.experimentTraceSource.';
const maxTags = 20;
function localDate(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ExperimentTraceFilter({ projectId, filters, tags, total, onApply, extraActive, onReset }: {
  projectId: string;
  filters?: ExperimentTraceFilters;
  tags: readonly TraceTag[];
  total?: number;
  extraActive?: boolean;
  onReset?: () => void;
  onApply: (filters: ExperimentTraceFilters | undefined) => void;
}) {
  const { t, localeTag } = useI18n();
  const [draft, setDraft] = useState(filters?.query ?? '');
  const [hosts, setHosts] = useState<string[]>([]);
  const host = filters?.traceHost ?? '';
  useEffect(() => {
    const request = new AbortController();
    createTraceOperations().filterOptions(projectId, request.signal).then(options => {
      if (!request.signal.aborted) setHosts(options.hosts ?? []);
    }).catch(() => { if (!request.signal.aborted) setHosts([]); });
    return () => request.abort();
  }, [projectId]);
  const [from, setFrom] = useState(() => localDate(new Date(filters?.timeFrom ?? experimentTracePeriod('7d').timeFrom)));
  const [to, setTo] = useState(() => localDate(filters?.timeTo ? new Date(filters.timeTo) : undefined));
  const [tagSearch, setTagSearch] = useState('');
  const [periodSearch, setPeriodSearch] = useState('');
  const selected = new Set(filters?.tagIds?.split(',') ?? []);
  const selectedTags = tags.filter(tag => selected.has(tag.id));
  const matchingTags = tags.filter(tag => tag.name.toLocaleLowerCase().includes(tagSearch.trim().toLocaleLowerCase()));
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

  function applyPeriod(period?: (typeof experimentTracePeriods)[number][0]) {
    onApply({ ...filters, period: undefined, timeFrom: undefined, timeTo: undefined,
      ...(period && experimentTracePeriod(period)) });
  }

  function toggleTag(id: string) {
    if (selected.has(id)) selected.delete(id);
    else if (selected.size < maxTags) selected.add(id);
    onApply({ ...filters, tagIds: [...selected].join(',') || undefined });
  }

  return <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background-secondary px-3.5 py-2.5">
    <ChoiceSelect label={t(prefix + 'host')} className="h-8 w-44 text-xs" value={host} allowCustom
      searchPlaceholder={t(prefix + 'host')} onValueChange={value => onApply({ ...filters, traceHost: value || undefined })}>
      <option value="">{t(prefix + 'host')}</option>
      {hosts.map(item => <option key={item} value={item}>{item}</option>)}
    </ChoiceSelect>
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
    <ChoicePopup label={t('tracePage.filterTime')} text={timeLabel} className="h-8 text-xs" panelClassName="w-72 p-2"
      onOpenChange={() => setPeriodSearch('')}>
      {close => <>
        <ChoiceSearch label={t('tracePage.filterTime')} value={periodSearch} onChange={setPeriodSearch} />
        <div className="overflow-auto overscroll-contain p-1">
          {[{ key: undefined, label: t('observation.trace-search.all-time') }, ...periods]
            .filter(item => [item.key, item.label].join(' ').toLowerCase().includes(periodSearch.trim().toLowerCase()))
            .map(({ key, label }) =>
              <button key={key ?? 'all'} type="button" aria-pressed={filters?.period === key}
                className="relative flex w-full items-center gap-2 rounded-md py-2 pr-2 pl-7 text-left hover:bg-background-secondary aria-pressed:bg-primary-subtle aria-pressed:text-primary"
                onClick={() => { applyPeriod(key); close(); }}>
                {filters?.period === key && <Check className="absolute left-2 size-3.5" aria-hidden />}{label}
              </button>)}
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
              close();
            }}>{t(prefix + 'applyTime')}</Button>
          </div>
        </div>
      </>}
    </ChoicePopup>
    <ChoicePopup label={t('tracePage.filterUserTag')} text={tagLabel} className="h-8 max-w-44 text-xs"
      panelClassName="w-72 p-2 text-xs" onOpenChange={() => setTagSearch('')}>
      {() => <>
        <ChoiceSearch label={t('tracePage.filterUserTag')} value={tagSearch} onChange={setTagSearch} />
        <div className="space-y-2 overflow-auto overscroll-contain">
          <p className="px-1 text-foreground-muted">{t(prefix + 'tagSelectionRule', { limit: maxTags })}</p>
          {tagSearch.trim() && !matchingTags.length && <p role="status" className="px-1 text-foreground-muted">{t('common.choiceEmpty')}</p>}
          {(['version', 'business'] as const).map(kind => {
            const items = matchingTags.filter(tag => tag.kind === kind);
            if (!items.length && tagSearch.trim()) return null;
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
      </>}
    </ChoicePopup>
    {(extraActive || draft || host || filters?.period || selected.size > 0) && <Button type="button" size="sm" variant="ghost"
      onClick={() => { setDraft(''); onApply(undefined); onReset?.(); }}>{t('tracePage.resetFilters')}</Button>}
    {total !== undefined && <span className="ml-auto text-xs text-foreground-muted">
      {t(prefix + 'matchCount', { count: total.toLocaleString(localeTag) })}
    </span>}
  </div>;
}

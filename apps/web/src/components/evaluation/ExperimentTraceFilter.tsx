'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { TraceFilters } from '@/lib/api/trace-operations';
import { useI18n } from '@/i18n/provider';

export type ExperimentTraceFilters = TraceFilters & { model?: string; ok?: boolean };

export function ExperimentTraceFilter({ onApply, loading }: {
  onApply: (filters: ExperimentTraceFilters | undefined) => void;
  loading: boolean;
}) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<ExperimentTraceFilters>({});
  const apply = () => onApply(filter);
  return <details className="rounded-md border border-border p-3 text-sm">
    <summary className="cursor-pointer font-medium">{t('evaluation.experimentTraceFilter.filterTracesAvailableForTheExperiment')}</summary>
    <div className="my-2 grid gap-2 sm:grid-cols-2">
      <label className="space-y-1">{t('evaluation.experimentTraceFilter.keyword')}<Input value={filter.query ?? ''} onChange={event => setFilter({ ...filter, query: event.target.value })} /></label>
      <label className="space-y-1">Agent<Input value={filter.agentName ?? ''} onChange={event => setFilter({ ...filter, agentName: event.target.value })} /></label>
      <label className="space-y-1">{t('evaluation.experimentTraceFilter.model')}<Input value={filter.model ?? ''} onChange={event => setFilter({ ...filter, model: event.target.value })} /></label>
      <label className="space-y-1">{t('evaluation.experimentTraceFilter.tagIdsCommaSeparated')}<Input value={filter.tagIds ?? ''} onChange={event => setFilter({ ...filter, tagIds: event.target.value })} /></label>
      <label className="space-y-1">{t('evaluation.experimentTraceFilter.startTime')}<Input type="datetime-local" value={filter.timeFrom ?? ''} onChange={event => setFilter({ ...filter, timeFrom: event.target.value })} /></label>
      <label className="space-y-1">{t('evaluation.experimentTraceFilter.endTime')}<Input type="datetime-local" value={filter.timeTo ?? ''} onChange={event => setFilter({ ...filter, timeTo: event.target.value })} /></label>
    </div>
    <label className="block space-y-1">
      {t('evaluation.experimentTraceFilter.executionHealth')}
      <select className="block rounded-md border border-border bg-background px-2 py-1" value={filter.ok === undefined ? '' : String(filter.ok)}
        onChange={event => setFilter({ ...filter, ok: event.target.value ? event.target.value === 'true' : undefined })}>
        <option value="">{t('common.all')}</option><option value="true">{t('evaluation.experimentTraceFilter.healthy')}</option><option value="false">{t('evaluation.experimentTraceFilter.anomalies')}</option>
      </select>
    </label>
    <div className="mt-2 flex gap-2">
      <Button type="button" size="sm" variant="outline" disabled={loading} onClick={apply}>{t('evaluation.experimentTraceFilter.applyFilters')}</Button>
      <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => {
        setFilter({}); onApply(undefined);
      }}>{t('evaluation.experimentTraceFilter.clearFilters')}</Button>
    </div>
  </details>;
}

'use client';

import { Button } from '@/components/ui/button';
import type { FaultMode } from '@/lib/api/benchmark';
import type { DatasetVersion } from '@/lib/api/evaluation';
import { reliabilityCaseFaultLabel, truncateCasePreview } from '@/lib/dataset-presentation';
import { useI18n } from '@/i18n/provider';

const copy = 'evaluation.experimentTraceSource.';
export function ExperimentExecutionCases({ cases, selected, reliability, faultModes, onChange }: {
  cases: DatasetVersion['cases'];
  selected: ReadonlySet<string>;
  reliability: boolean;
  faultModes?: readonly FaultMode[];
  onChange(value: ReadonlySet<string> | ((previous: ReadonlySet<string>) => ReadonlySet<string>)): void;
}) {
  const { t, locale, localeTag } = useI18n();

  return <section aria-label={t(copy + 'executionCases')}>
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <h3 className="mr-auto text-xs font-bold">{t(copy + 'executionCases')}</h3>
      <span className="text-[11.5px] text-foreground-muted" role="status">{t(copy + 'selectedCases', {
        count: selected.size.toLocaleString(localeTag), total: cases.length.toLocaleString(localeTag),
      })}</span>
      <Button type="button" variant="ghost" size="sm" className="h-[30px] rounded-lg px-3.5 text-xs font-semibold text-foreground-secondary"
        onClick={() => onChange(new Set(cases.map(item => item.id)))}>{t(copy + 'selectAllCases')}</Button>
      <Button type="button" variant="ghost" size="sm" className="h-[30px] rounded-lg px-3.5 text-xs font-semibold text-foreground-secondary"
        onClick={() => onChange(new Set())}>{t(copy + 'clearAllCases')}</Button>
    </div>
    <div className="max-h-[360px] overflow-auto overscroll-contain rounded-[10px] border border-border">
      {cases.map((item, index) => <label key={item.id}
        className={'flex cursor-pointer gap-2.5 border-b border-border px-3 py-2.5 ' + (selected.has(item.id) ? 'bg-primary-subtle' : '')}>
        <input type="checkbox" className="accent-primary" checked={selected.has(item.id)}
          aria-label={t(copy + 'toggleCase', { index: index + 1 })} onChange={event => {
            const checked = event.target.checked;
            onChange(previous => {
              const next = new Set(previous);
              if (checked) next.add(item.id); else next.delete(item.id);
              return next;
            });
          }} />
        <span className="min-w-0 flex-1" title={item.input}>
          <span className="block break-words text-xs font-bold">{reliability
            ? reliabilityCaseFaultLabel(item.values, faultModes, locale) || t(copy + 'unspecifiedFault')
            : truncateCasePreview(item.input, 120)}</span>
          {reliability && <span className="block truncate text-[11px] text-foreground-muted">{item.input || t(copy + 'noInput')}</span>}
        </span>
      </label>)}
      {!cases.length && <div className="p-4 text-xs text-foreground-muted">{t(copy + 'noCases')}</div>}
    </div>
  </section>;
}

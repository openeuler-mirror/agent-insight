'use client';

import { useEffect, useRef } from 'react';
import type { DatasetVersion } from '@/lib/api/evaluation';
import { useI18n } from '@/i18n/provider';

const copy = 'evaluation.experimentTraceSource.';
export function ExperimentExecutionCases({ cases, selected, onChange }: {
  cases: DatasetVersion['cases'];
  selected: ReadonlySet<string>;
  onChange(value: ReadonlySet<string> | ((previous: ReadonlySet<string>) => ReadonlySet<string>)): void;
}) {
  const { t, localeTag } = useI18n();
  const page = useRef<HTMLInputElement>(null);
  const all = cases.length > 0 && selected.size === cases.length;
  const partial = selected.size > 0 && !all;
  useEffect(() => { if (page.current) page.current.indeterminate = partial; }, [partial]);

  return <section className="rounded-lg border border-border" aria-label={t(copy + 'executionCases')}>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2.5 text-xs">
      <h3 className="font-semibold">{t(copy + 'executionCases')}</h3>
      <span className="text-foreground-muted" role="status">{t(copy + 'selectedCases', {
        count: selected.size.toLocaleString(localeTag), total: cases.length.toLocaleString(localeTag),
      })}</span>
    </div>
    <div className="max-h-[min(42dvh,420px)] overflow-auto overscroll-contain">
      <table className="w-full min-w-[420px] border-collapse text-left text-xs">
        <thead className="sticky top-0 bg-background-secondary text-foreground-muted">
          <tr className="border-b border-border">
            <th scope="col" className="w-10 px-3 py-2">
              <input ref={page} className="accent-primary" type="checkbox" checked={all} disabled={!cases.length}
                aria-label={t(copy + 'toggleAllCases')} onChange={event => {
                  onChange(event.target.checked ? new Set(cases.map(item => item.id)) : new Set());
                }} />
            </th>
            <th scope="col" className="w-16 px-3 py-2">#</th>
            <th scope="col" className="px-3 py-2">{t(copy + 'taskInput')}</th>
          </tr>
        </thead>
        <tbody>
          {cases.map((item, index) => <tr key={item.id} className={
            'border-b border-border last:border-b-0 ' + (selected.has(item.id) ? 'bg-primary-subtle' : '')}>
            <td className="px-3 py-2"><input className="accent-primary" type="checkbox" checked={selected.has(item.id)}
              aria-label={t(copy + 'toggleCase', { index: index + 1 })} onChange={event => {
                const checked = event.target.checked;
                onChange(previous => {
                  const next = new Set(previous);
                  if (checked) next.add(item.id); else next.delete(item.id);
                  return next;
                });
              }} /></td>
            <td className="px-3 py-2 tabular-nums text-foreground-muted" title={item.id}>{index + 1}</td>
            <td className="max-w-[640px] truncate px-3 py-2" title={item.input}>{item.input || '—'}</td>
          </tr>)}
          {!cases.length && <tr><td colSpan={3} className="p-4 text-center text-foreground-muted">{t(copy + 'noCases')}</td></tr>}
        </tbody>
      </table>
    </div>
  </section>;
}

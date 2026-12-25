'use client';

import { useState, type ReactNode } from 'react';
import { FlowPage } from './ExperimentFlow';
import { Search, X } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { benchmarkColumnText, type BenchmarkColumn, type FaultMode } from '@/lib/api/modules/evaluation/benchmark';
import type { DatasetVersion } from '@/lib/api/modules/evaluation/evaluation';
import { reliabilityCaseFaultLabel, truncateCasePreview } from '@/lib/modules/evaluation/dataset-presentation';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { useI18n } from '@/i18n/provider';

const copy = 'evaluation.experimentTraceSource.';
const casesCopy = 'evaluation.benchmarkExperimentForm.';
type Case = DatasetVersion['cases'][number];

function taskLabel(item: Case) {
  return item.externalCaseId || benchmarkColumnText(item, 'values.externalCaseId') || item.id;
}

function columnText(item: Case, path: string) {
  if (path === 'externalCaseId') return taskLabel(item);
  const value = benchmarkColumnText(item, path);
  return path === 'input' ? value.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/\s+/g, ' ').trim() : value;
}

export function ExperimentExecutionCases({ cases, selected, reliability, faultModes, benchmark, renderCaseMeta, onChange }: {
  cases: DatasetVersion['cases'];
  selected: ReadonlySet<string>;
  reliability: boolean;
  faultModes?: readonly FaultMode[];
  benchmark?: DatasetVersion['benchmark'];
  renderCaseMeta?: (item: Case) => ReactNode;
  onChange(value: ReadonlySet<string> | ((previous: ReadonlySet<string>) => ReadonlySet<string>)): void;
}) {
  const { t, locale, localeTag } = useI18n();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const needle = query.trim().toLowerCase();
  const compact = /^[\da-z\s._:/-]+$/.test(needle) ? needle.replace(/[^\da-z]/g, '') : '';
  const presentation = benchmark?.presentation?.caseTable;
  const searchLabel = t(copy + (benchmark ? 'searchTaskIdentifier' : 'searchCases'));
  const matched = cases.filter(item => {
    if (!needle) return true;
    if (benchmark) return taskLabel(item).toLowerCase().includes(needle);
    return ['externalCaseId', 'input'].some(path => {
      const value = columnText(item, path).toLowerCase();
      return value.includes(needle) || (compact && value.replace(/[^\da-z]/g, '').includes(compact));
    });
  });
  const pages = Math.max(1, Math.ceil(matched.length / 8));
  const current = Math.min(page,pages);
  const visible = matched.slice((current-1)*8,current*8);
  const fallbackColumns: BenchmarkColumn[] = [
    { path: 'externalCaseId', label: t('evaluation.datasetParity.harborTaskIdentifier'), type: 'code' },
    { path: 'input', label: t('evaluation.datasetParity.harborTaskInstruction'), type: 'text' },
  ];
  const columns = presentation?.columns.length ? presentation.columns : fallbackColumns;

  function select(id: string, checked: boolean) {
    onChange(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  return <section aria-label={t(copy + 'executionCases')}>
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <h3 className="mr-auto text-xs font-bold">{t(copy + 'executionCases')}</h3>
      <span className="text-[11.5px] text-foreground-muted" role="status">{t(copy + 'selectedCases', {
        count: selected.size.toLocaleString(localeTag), total: cases.length.toLocaleString(localeTag),
      })}</span>
      <Button type="button" size="sm" variant="outline" disabled={!matched.length}
        onClick={() => onChange(previous => new Set([...previous, ...matched.map(item => item.id)]))}>
        {t(needle ? casesCopy + 'selectFilteredCases' : copy + 'selectAllCases')}
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={!selected.size} onClick={() => onChange(new Set())}>
        {t(copy + 'clearAllCases')}
      </Button>
    </div>
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <div className="relative w-full max-w-[420px]">
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-foreground-muted" />
        <Input className="h-8" style={{ paddingInlineStart: 32, paddingInlineEnd: query ? 32 : 10 }}
          value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} aria-label={searchLabel} placeholder={searchLabel} />
        {query && <button type="button" className="absolute right-2 top-2 text-foreground-muted"
          aria-label={t(casesCopy + 'clearCaseSearch')} onClick={() => { setQuery(''); setPage(1); }}><X aria-hidden className="size-4" /></button>}
      </div>
      {needle && <span className="text-xs text-foreground-muted">{t(casesCopy + 'matchCount', { count: matched.length })}</span>}
    </div>
    <div className="max-h-[360px] overflow-auto overscroll-contain rounded-[10px] border border-border">
      {benchmark ? <table className="w-full min-w-[550px] table-fixed text-left text-xs">
        <thead className="sticky top-0 z-10 bg-background-secondary text-foreground-muted"><tr>
          <th scope="col" className="w-11" aria-label={t(copy + 'selectAllCases')} />
          {columns.map(column => <th scope="col" key={column.path}
            className={'px-3 py-2' + (column.path === 'externalCaseId' ? ' w-[32%]' : column.type === 'number' ? ' text-right' : '')}>
            {evaluationPublicText(column.label)}
          </th>)}
        </tr></thead>
        <tbody className="divide-y divide-border">{visible.map(item => {
          const checked = selected.has(item.id);
          return <tr key={item.id} className={'cursor-pointer hover:bg-background-secondary' + (checked ? ' bg-primary-subtle' : '')}
            onClick={() => select(item.id, !checked)}>
            <td className="px-3 py-2"><input type="checkbox" checked={checked} aria-label={taskLabel(item)}
              onClick={event => event.stopPropagation()} onChange={event => select(item.id, event.target.checked)} /></td>
            {columns.map(column => {
              const value = columnText(item, column.path);
              return <td key={column.path} title={value} className={'truncate px-3 py-2' +
                (column.type === 'code' ? ' font-mono' : column.type === 'number' ? ' text-right tabular-nums' : '')}>
                {(column.truncate && value.length > column.truncate ? value.slice(0, column.truncate) + '…' : value) || '—'}
              </td>;
            })}
          </tr>;
        })}</tbody>
      </table> : visible.map(item => <label key={item.id}
        className={'flex cursor-pointer gap-2.5 border-b border-border px-3 py-2.5 ' + (selected.has(item.id) ? 'bg-primary-subtle' : '')}>
        <input type="checkbox" className="accent-primary" checked={selected.has(item.id)}
          aria-label={t(copy + 'toggleCase', { index: cases.indexOf(item) + 1 })} onChange={event => select(item.id, event.target.checked)} />
        <span className="min-w-0 flex-1" title={item.input}>
          <span className="block break-words text-xs font-bold">{reliability
            ? reliabilityCaseFaultLabel(item.values, faultModes, locale) || t(copy + 'unspecifiedFault')
            : truncateCasePreview(item.input, 120)}</span>
          <span className="mt-1 block truncate text-[11px] text-foreground-muted">
            {item.id} · {t('evaluation.flow.turnCount', { count: Array.isArray(item.values?.turns) ? item.values.turns.length : 1 })}
            {item.expectedOutput && ' · ' + t('evaluation.flow.expectedOutput') + '  ' + item.expectedOutput}
          </span>
          {renderCaseMeta?.(item)}
          {reliability && <span className="block truncate text-[11px] text-foreground-muted">{item.input || t(copy + 'noInput')}</span>}
        </span>
      </label>)}
      {!matched.length && <div className="p-4 text-xs text-foreground-muted">{t(needle ? casesCopy + 'noMatchingCases' : copy + 'noCases')}</div>}
    </div>
    <FlowPage page={current} count={pages} onPage={setPage} />
  </section>;
}

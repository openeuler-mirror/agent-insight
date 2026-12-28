'use client';

import { useId, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, MessagesSquare, Plus, Route, ShieldCheck, Trophy, Zap } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import { confirmationRows } from '@/lib/modules/evaluation/experiment-flow';
import { datasetSources, type DatasetSource } from './ExperimentAssetCreator';

const k = 'evaluation.flow.';

export function FlowPage({ page, count, onPage }: { page:number; count:number; onPage(page:number):void }) {
  const { t } = useI18n();
  return count > 1 && <nav aria-label={t('evaluation.evaluatorLibrary.pagination')} className="mt-3 flex items-center justify-end gap-3 text-xs">
    <Button size="sm" type="button" variant="outline" disabled={page <= 1} onClick={() => onPage(page-1)}>
      {t('evaluation.benchmarkResultView.previousPage')}</Button>
    <span>{page} / {count}</span>
    <Button size="sm" type="button" variant="outline" disabled={page >= count} onClick={() => onPage(page+1)}>
      {t('evaluation.benchmarkResultView.nextPage')}</Button>
  </nav>;
}

export const splitPane = 'grid min-w-0 items-start gap-5 lg:grid-cols-[clamp(210px,22vw,304px)_minmax(0,1fr)]';
export const sidePane = 'min-w-0 space-y-3 lg:border-r lg:border-border lg:pr-5';
export const sectionTitle = 'text-sm font-bold text-foreground';
export const flowControl = 'h-9 max-w-full rounded-lg border border-input-border bg-background px-2 text-sm';

export function FlowOption({ label, help, active, onClick, disabled, compact }: {
  label:string; help?:string; active:boolean; onClick():void; disabled?:boolean; compact?:boolean;
}) {
  return <button type="button" aria-pressed={active} disabled={disabled} onClick={onClick}
    className={'flex w-full items-start gap-2 rounded-lg border px-3 text-left text-xs leading-relaxed transition-colors disabled:cursor-not-allowed disabled:opacity-50 ' +
      (compact ? 'py-2.5 ' : 'py-3.5 ') +
      (active ? 'border-primary bg-primary-subtle' : 'border-border hover:bg-background-secondary')}>
    <span className={'mt-1 grid size-3.5 shrink-0 place-items-center rounded-full border ' + (active ? 'border-primary' : 'border-foreground-muted')}>
      {active && <span className="size-2 rounded-full bg-primary" />}</span>
    <span className={compact ? 'min-w-0 flex-1' : 'min-w-0'}>
      <span title={compact ? label : undefined} className={compact ? 'block truncate font-semibold' : 'block break-words font-semibold'}>{label}</span>
      {help && <span className="mt-1.5 block text-foreground-muted">{help}</span>}
    </span>
  </button>;
}

const datasetPageSize = 9;
const datasetIcons = { ideal_output: MessagesSquare, trajectory: Route, reliability: ShieldCheck, trigger: Zap, benchmark: Trophy };

export type DatasetChoice = {
  id:string; name:string; datasetId?:string; revision?:string; count?:number; state:string;
  description?:string; kind?:keyof typeof datasetIcons; disabled?:boolean; updatedAt?:string; tags?:readonly string[];
};

export function DatasetCards<T extends DatasetChoice>({ rows, current, onSelect, onBack, onNew, more, footer, selected, children, title }: {
  rows:T[]; current?:string; onSelect(item:T):void; onBack():void; onNew(source:DatasetSource):void;
  more?:ReactNode; footer:ReactNode; selected?:ReactNode; children?:ReactNode; title?:string;
}) {
  const { t, localeTag } = useI18n();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const id = useId();

  if (current) return <section className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-3 border-b border-border pb-3">
      <Button type="button" size="sm" variant="ghost" className="shrink-0 px-2 text-foreground-secondary" onClick={onBack}>
        <ArrowLeft size={14} aria-hidden />{t('common.back')}
      </Button>
      <h2 className={sectionTitle + ' min-w-0 truncate'} title={title}>{title || t(k + 'selectCases')}</h2>
      {selected}
    </div>
    {footer}
    {children}
  </section>;

  const needle = query.trim().toLowerCase();
  const matches = rows.filter(row => [row.name, row.description, ...row.tags ?? []].some(s => s?.toLowerCase().includes(needle)));
  const pages = Math.max(1, Math.ceil(matches.length / datasetPageSize));
  const position = Math.min(page,pages);
  const offset = (position - 1) * datasetPageSize;
  return <section className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className={sectionTitle + ' mr-auto'}>{t(k + 'chooseData')}</h2>
      <Input className="w-48" type="search" placeholder={t('evaluation.experimentDataset.search')} value={query}
        aria-label={t('evaluation.experimentDataset.search')} onChange={event => { setQuery(event.target.value); setPage(1); }} />
      <button type="button" popoverTarget={id} className="flex items-center gap-1 rounded-lg border border-primary-border px-3 py-2 text-xs text-primary hover:bg-primary-subtle"
        onClick={event => {
          const anchor = event.currentTarget.getBoundingClientRect();
          const menu = document.getElementById(id);
          if (menu) {
            menu.style.top = Math.min(anchor.bottom+5,window.innerHeight-230) + 'px';
            menu.style.left = Math.max(8,anchor.right-215) + 'px';
          }
        }}><Plus size={14} />{t(k + 'newDataset')}<ChevronDown size={12}/></button>
      <div popover="auto" id={id} className="fixed inset-auto m-0 w-[215px] rounded-lg border border-border bg-card p-1.5 text-xs text-foreground shadow-md">
        {datasetSources.map(source => <button type="button" key={source} className="block w-full rounded-md p-2.5 text-left hover:bg-background-secondary"
          onClick={event => { event.currentTarget.parentElement?.hidePopover(); onNew(source); }}>{t(k + source)}</button>)}
      </div>
    </div>
    {footer}
    <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, max(268px, 31%)), 1fr))' }}>
      {matches.slice(offset, offset + datasetPageSize).map(row => {
        const kind = row.kind ?? 'benchmark';
        const Icon = datasetIcons[kind];
        const description = row.description?.trim();
        const updated = Date.parse(row.updatedAt ?? '');
        const subtitle = description && description !== row.name ? description : Number.isFinite(updated)
          ? t('evaluation.datasetParity.updatedAt', { date: new Date(updated).toLocaleString(localeTag, { dateStyle: 'medium', timeStyle: 'short' }) })
          : '';
        return <button type="button" key={row.id} disabled={row.disabled || row.state === 'unavailable'}
          className="flex min-w-0 flex-col gap-2 rounded-xl border border-border p-3.5 text-left text-xs transition-colors enabled:hover:border-primary-border enabled:hover:bg-background-secondary disabled:cursor-not-allowed disabled:opacity-60"
          onClick={() => onSelect(row)}>
          <span className="flex w-full items-center gap-2">
            <strong title={row.name} className="min-w-0 flex-1 truncate text-sm">{row.name}</strong>
            {row.revision && <span className="shrink-0 rounded bg-background-secondary px-1.5 py-0.5 text-foreground-muted">v{row.revision}</span>}
          </span>
          <span title={subtitle} className="line-clamp-2 min-h-9 w-full break-words leading-[18px] text-foreground-secondary">{subtitle}</span>
          <span className="mt-auto flex w-full flex-wrap items-center gap-2 text-foreground-muted">
            <span className="mr-auto inline-flex items-center gap-1.5">
              <Icon size={14} className="shrink-0 text-primary" aria-hidden />{t(k + kind)}
            </span>
            {row.count !== undefined && <span>{t('evaluation.experimentDataset.caseCount',{count:row.count})}</span>}
            {!row.revision && <span>{t('evaluation.experimentDataset.state.' + row.state)}</span>}
          </span>
        </button>;
      })}
    </div>
    {!matches.length && <p className="p-6 text-center text-xs text-foreground-muted">{t('evaluation.evaluatorLibrary.noMatches')}</p>}
    <FlowPage page={position} count={pages} onPage={setPage} />
    {more}
  </section>;
}

export function ExperimentConfirmation({ summary, cases, evidence, manual, traceAgent, children }: {
  traceAgent?(key:string): string | undefined;
  summary: readonly [string, string][]; cases:Parameters<typeof confirmationRows>[0]; evidence?:Parameters<typeof confirmationRows>[1];
  manual:boolean; children:ReactNode;
}) {
  const { t } = useI18n();
  const [page, setPage] = useState(1);
  const rows = confirmationRows(cases,evidence);
  const pages = Math.max(1, Math.ceil(rows.length/8));
  const current = Math.min(pages,page);
  return <div className={splitPane}>
    <aside className={sidePane}>
      <h2 className={sectionTitle}>{t(k + 'configuration')}</h2>
      {children}
      <dl className="divide-y divide-border">
        {summary.map(([label,value]) => <div key={label} className="grid grid-cols-[35%_1fr] gap-2 py-2.5 text-xs">
          <dt className="text-foreground-muted">{label}</dt><dd className="break-words font-medium">{value}</dd>
        </div>)}
      </dl>
    </aside>
    <div className="min-w-0">
      <h2 className={sectionTitle + ' mb-3'}>{t(k + (manual ? 'selectedTraces' : 'selectedCases'), {count:rows.length})}</h2>
      <div className="overflow-auto rounded-lg border border-border">
        <table className="w-full min-w-[540px] table-fixed text-left text-xs">
          <thead className="bg-background-secondary text-foreground-secondary"><tr>
            <th className="w-[24%] px-4 py-3">{t(k + (manual ? 'traceId' : 'caseId'))}</th>
            <th className="px-4 py-3">{t(k + 'input')}</th><th className="w-[30%] px-4 py-3">{t(k + 'expectedOutput')}</th>
          </tr></thead>
          <tbody>
          {manual && !rows.length && <tr><td colSpan={3} className="border-t border-border p-6 text-center text-foreground-muted">
            {t(k+'watchOnly')}
          </td></tr>}
          {rows.slice((current-1)*8,current*8).map(row => <tr key={row.key} className="border-t border-border align-top">
            <td className="px-4 py-3">
              <div title={row.id} className="truncate font-mono">{row.id}</div>
              {traceAgent && <div className="mt-1 break-words text-foreground-muted">{traceAgent(row.key)}</div>}
            </td>
            <td className="break-words px-4 py-3">{row.turns.length > 1 ? <details>
              <summary className="cursor-pointer text-primary">{t(k+'turnCount',{count:row.turns.length})} · {row.turns[0]}</summary>
              {row.turns.slice(1).map((turn,i) => <p key={i} className="mt-1">{i+2}. {turn}</p>)}
            </details> : <p className="line-clamp-3" title={row.input}>{row.input}</p>}</td>
            <td className="break-words px-4 py-3"><p title={row.reference} className="line-clamp-3">{row.reference || '-'}</p></td>
          </tr>)}</tbody>
        </table>
      </div>
      <FlowPage page={current} count={pages} onPage={setPage} />
    </div>
  </div>;
}

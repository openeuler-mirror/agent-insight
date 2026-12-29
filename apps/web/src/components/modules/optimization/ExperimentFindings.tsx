'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useI18n } from '@/i18n/provider';
import { Button } from '@/components/shared/ui/button';
import { Pagination } from '@/components/modules/diagnosis/pagination';
import type { SourceFinding } from '@/lib/api/modules/optimization/skill-candidates';
import { FindingSource } from './FindingSource';
import { findingSelection, groupFindings, optimizationFindings } from '@/lib/modules/optimization/experiment-optimization';

const k = 'optimization.experiments.';
const pageSize = 6;
export const box = 'rounded-xl border border-card-border bg-card p-5 min-w-0';
export const muted = 'text-xs text-foreground-muted leading-5';
export const link = 'text-xs text-primary hover:underline';
export const field = 'h-9 rounded-md border border-border bg-background px-3 text-sm';
export const check = 'size-4 shrink-0 accent-primary';
export const tag = 'rounded-md bg-background-secondary px-2 py-1 text-xs text-foreground-secondary';

export function ExperimentSources({ id, name, cases = [] }: { id: string; name: string; cases?: string[] }) {
  const experiment = '/experiments/' + encodeURIComponent(id);
  return <div className="min-w-0">
    <Link className={link + ' break-words'} href={experiment} target="_blank" rel="noopener">{name} ↗</Link>
    <div className="mt-1 flex max-h-16 flex-wrap gap-x-3 gap-y-1 overflow-auto">
      {cases.map(caseId => <Link key={caseId} href={experiment + '/cases/' + encodeURIComponent(caseId)}
        className="text-xs break-all text-foreground-secondary hover:text-primary hover:underline" target="_blank" rel="noopener">{caseId}</Link>)}
    </div>
  </div>;
}

export function ExperimentFindings({ faults, busy, onConfirm, initial, initialConstraints, confirmed, next, choices, choose }: {
  faults: SourceFinding[]; busy: boolean;
  onConfirm(points: Omit<SourceFinding, 'digest'>[], constraints: string): void; initial?: string[]; initialConstraints?: string;
  choices: ReadonlyMap<string, boolean>; choose(sources: { id: string }[], checked: boolean): void;
  confirmed?: SourceFinding[]; next(): void;
}) {
  const { t } = useI18n();
  const items = optimizationFindings(faults, confirmed);
  const { groups, points } = findingSelection(items, confirmed ? items.map(item => item.id) : initial, confirmed ? new Map() : choices);
  const selected = new Set(points.map(p => p.id));
  const [page, setPage] = useState(1);
  const [constraints, setConstraints] = useState(initialConstraints ?? '');
  const team = points.find(p => p.team)?.team;
  const incompatible = !!team && points.some(p => p.team?.member !== team.member || p.team?.subjectId !== team.subjectId);
  const unavailable = !!team && points.some(p => !p.traceSource);
  const all = points.length === items.length;
  const count = points.length;
  return <section className={box}>
    <div className="flex items-start justify-between gap-4">
      <div><h2 className="font-semibold">{t(k + (confirmed ? 'confirmed' : 'existing'), { count: groups.length })}</h2>
        {!confirmed && !!groups.length && <p className={muted + ' mt-1'}>{t(k + 'chooseIssues')}</p>}</div>
      {!confirmed && !!groups.length && <button type="button" className={link} onClick={() => choose(items, !all)}>
        {t(k + (all ? 'none' : 'all'))}</button>}
    </div>
    {!confirmed && !groups.length ? <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-center">
      <h3 className="text-base font-medium">{t(k + 'empty')}</h3>
      <p className={muted}>{t(k + 'emptyHint')}</p>
    </div> : <>
      <div className="mt-4 divide-y divide-border border-y border-border">
        {groups.slice((page - 1) * pageSize, page * pageSize).map(({ key, points: sources }) => {
          const point = sources[0];
          const checked = sources.some(row => selected.has(row.id));
          const partial = checked && sources.some(row => !selected.has(row.id));
          const showSources = partial || sources.length > 30 || (initial && sources.length > 1 &&
            sources.some(row => initial.includes(row.id)) && sources.some(row => !initial.includes(row.id)));
          return <div key={key} className="flex min-w-0 flex-col gap-3 py-4 md:flex-row md:items-center md:gap-8">
            <label className={'flex min-w-0 flex-1 items-start gap-3' + (confirmed ? '' : ' cursor-pointer')}>
              {!confirmed && <input type="checkbox" aria-label={point.title} className={check + ' mt-1'} checked={checked}
                ref={input => { if (input) input.indeterminate = partial; }}
                onChange={e => choose(sources, e.target.checked)} />}
              <span className="min-w-0 break-words">
                <span className="flex flex-wrap items-center gap-2"><strong>{point.title}</strong>
                  {!point.diagnosisId && <span className={tag}>{t(k + point.category)}</span>}</span>
                {point.change !== point.title && <span className="mt-1 block whitespace-pre-wrap text-foreground-secondary">{point.change}</span>}
              </span>
            </label>
            <div className="max-h-40 space-y-2 overflow-auto md:max-w-[45%]">
              {sources.map(row => <div key={row.id} className="flex items-center justify-end gap-2">
                {!confirmed && showSources && checked && <input type="checkbox" className={check}
                  aria-label={[row.experimentName, ...row.caseIds, row.diagnosisId].filter(Boolean).join(' · ')}
                  checked={selected.has(row.id)} onChange={e => choose([row], e.target.checked)} />}
                <FindingSource point={row} />
              </div>)}
            </div>
          </div>;
        })}
      </div>
      {groups.length > pageSize && <Pagination pageSize={pageSize} page={page} total={groups.length} onPageChange={setPage} />}
      {confirmed ? <div className="mt-4 flex justify-end">
        <Button disabled={busy} onClick={next}>{t(k + 'viewStrategy')}</Button>
      </div> : <>
        {team && <p className={muted + ' mt-3'} role="status">
          {t(incompatible ? 'team.oneMember' : unavailable ? 'team.invalidSource' : 'team.fullReplay')}
        </p>}
        <details className="mt-4" open={initialConstraints ? true : undefined}><summary className="cursor-pointer text-xs text-foreground-secondary">{t(k + 'constraints')}</summary>
          <textarea className={field + ' mt-2 min-h-20 w-full py-2'} aria-label={t(k + 'constraints')} maxLength={8000}
            value={constraints} onChange={e => setConstraints(e.target.value)} /></details>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <p className={muted}>{points.length > 30 ? t(k + 'limit') : t(k + 'picked', { issues: groupFindings(points).length, count })}</p>
          <Button disabled={busy || incompatible || unavailable || !points.length || points.length > 30} onClick={() => onConfirm(points, constraints.trim())}>
            {t(k + 'configure')}
          </Button>
        </div>
      </>}
    </>}
  </section>;
}

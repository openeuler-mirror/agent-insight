'use client';

import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import { SmartViewerConfigProvider } from '@/components/modules/observation/SmartViewer';
import { TraceTimeline } from '@/components/modules/observation/TraceTimeline';
import { Button } from '@/components/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/shared/ui/dialog';
import { useI18n } from '@/i18n/provider';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { scoringSummary } from '@/lib/modules/evaluation/evaluation-scoring-evidence';
import { evaluatorFailureMessage } from '@/lib/modules/evaluation/experiment-case-progress';
import { experimentCaseHref } from '@/lib/modules/evaluation/experiment-case-page';
import {
  comparisonIssue, comparisonLetter, comparisonWarning, outputDifference, roundRecovery, scoreLabel,
  type Comparison, type ComparisonCase, type ComparisonMetric, type ComparisonRow,
} from '@/lib/modules/evaluation/experiment-comparison';
import { indexTraceSpans } from '@/lib/modules/observation/trace-detail';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';

const k = 'evaluation.compare.';
const api = createObservationClient();

function ExecutionTrace({ projectId, traceId, spanId }: { projectId: string; traceId: string; spanId?: string }) {
  const { t } = useI18n();
  const read = useCallback((signal: AbortSignal) => api.detail(projectId, traceId, signal), [projectId, traceId]);
  const state = useInsightRead(read);
  const trace = state?.data;
  const index = useMemo(() => trace && indexTraceSpans(trace.spans, trace.rootSpanId), [trace]);
  const path = '/trace/' + encodeURIComponent(traceId);
  const link = (id?: string) => id ? path + '?' + new URLSearchParams({ spanId: id }) : path;
  return <div className="min-w-0 space-y-3">
    <Link className="inline-flex items-center gap-1 text-primary" href={link(spanId)} target="_blank" rel="noopener noreferrer">
      {t(k + 'openTrace')}<ExternalLink size={13} /></Link>
    <InsightReadState state={state} loading={t(k + 'loadingTrace')} />
    {!!index?.items.length && <SmartViewerConfigProvider jsonCollapsed={2}>
      <TraceTimeline index={index} fullIndex={index} projectId={projectId} initialSpanId={spanId} spanHref={link} />
    </SmartViewerConfigProvider>}
    {index && !index.items.length && <p>{t('observation.trace-timeline.no-matching-steps')}</p>}
  </div>;
}

function Output({ baseline, output }: { baseline?: string; output?: string }) {
  const { t } = useI18n();
  if (output === undefined) return <span className="text-foreground-muted">{t(k + 'nothing')}</span>;
  const change = baseline !== undefined && outputDifference(baseline, output);
  if (!change) return <>{output || t(k + 'nothing')}</>;
  return <>{change.before}
    {change.removed && <del className="bg-error-subtle text-error">{change.removed}</del>}
    {change.added && <ins className="bg-success-subtle text-success no-underline">{change.added}</ins>}
    {change.after}</>;
}

interface ComparisonProps {
  projectId: string;
  row: ComparisonRow;
  metric: ComparisonMetric;
  table: Comparison;
  position: number;
  count: number;
  initialIndex?: number;
  label(metric: ComparisonMetric): string;
  hint(item: ComparisonCase): string;
  onMove(index: number): void;
  onClose(): void;
}

export default function ExperimentCaseComparison({ projectId, row, metric, table, position, count, initialIndex,
  label, hint, onMove, onClose }: ComparisonProps) {
  const { t } = useI18n();
  const [active, setActive] = useState(initialIndex);
  const [highlight, setHighlight] = useState(true);
  const warning = comparisonWarning(comparisonIssue(row, metric));
  const recovery = useMemo(() => roundRecovery(table, metric), [table, metric]);
  const restored = recovery?.lost.includes(row.key) && recovery.restored.includes(row.key);
  const selected = active === undefined ? undefined : row.items[active];
  const tabClass = (isActive: boolean) => 'shrink-0 rounded-md px-3 py-2 ' +
    (isActive ? 'bg-card font-medium text-primary shadow-sm' : 'hover:bg-card');
  const links = (i: number, item: ComparisonCase) => {
    const experiment = table.runs[i].experiment;
    const detail = experimentCaseHref(experiment.id, item.id);
    return <div className="mt-auto flex flex-wrap gap-3 text-primary">
      {active === undefined && <button type="button" onClick={() => setActive(i)}>
        {t(k + (item.traceId ? 'showTrace' : 'viewEvidence'))}</button>}
      <Link href={detail} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1">
        {t(k + 'showCase')}<ExternalLink size={12} /></Link>
    </div>;
  };
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="inset-y-0 left-auto right-0 m-0 h-dvh max-h-dvh w-full max-w-6xl grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto_minmax(0,1fr)] overflow-hidden rounded-none p-0 text-xs open:gap-0 md:w-[86vw]">
      <div className="flex items-center gap-3 border-b border-border px-5 py-3 pr-14">
        <DialogTitle className="truncate text-base" title={row.key}>{row.key} · {label(metric)}</DialogTitle>
        {recovery && restored && <span className="ai-badge-g shrink-0">{t(k + 'restored', {round:table.runs[recovery.latest].experiment.optimization!.round})}</span>}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" aria-label={t(k + 'previous')} disabled={!position} onClick={() => onMove(position - 1)}><ChevronLeft size={14} /></Button>
          {position + 1} / {count}
          <Button variant="outline" size="sm" aria-label={t(k + 'next')} disabled={position + 1 >= count} onClick={() => onMove(position + 1)}><ChevronRight size={14} /></Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3">
        <div className="flex max-w-full gap-1 overflow-x-auto rounded-lg bg-background-secondary p-1">
          <button type="button" aria-pressed={active === undefined} className={tabClass(active === undefined)}
            onClick={() => setActive(undefined)}>{t(k + 'inspect')}</button>
          {row.items.map((item, i) => <button key={table.runs[i].experiment.id} type="button" aria-pressed={active === i}
            ref={node => { if (node && active === i) node.scrollIntoView({ block:'nearest', inline:'nearest' }); }}
            className={tabClass(active === i)} onClick={() => setActive(i)} title={table.runs[i].experiment.name}>
            {comparisonLetter(i)} · {t(k + (item?.traceId ? 'traceTab' : 'viewEvidence'))}</button>)}
        </div>
        {active === undefined && <label className="ml-auto flex items-center gap-2">
          <input type="checkbox" checked={highlight} onChange={event => setHighlight(event.target.checked)} />{t(k + 'highlight')}</label>}
      </div>
      <div key={row.key + '/' + active} className="min-w-0 space-y-4 overflow-auto p-5">
        <DialogDescription className="text-xs">{warning ? t(k + warning) :
          table.runs.map((_, i) => comparisonLetter(i) + ' · ' + scoreLabel(row.items[i], metric)).join('　/　')}</DialogDescription>
        <div className="flex min-w-0 gap-3 overflow-x-auto pb-2">
          {table.runs.map(({ experiment }, i) => {
            if (active !== undefined && active !== i) return null;
            const item = row.items[i];
            const result = item?.results.get(metric.id);
            const reason = result?.status === 'unscored' ? evaluatorFailureMessage(t, result.failureCode, result.reason) : scoringSummary(result?.evidence);
            return <section key={experiment.id} className={'flex min-w-[min(300px,85%)] flex-1 flex-col gap-3 rounded-lg border bg-card p-4 wrap-anywhere ' +
              (i === 0 ? 'z-10 border-primary-border sm:sticky sm:left-0' : 'border-border')}>
              <h3 className="font-semibold">{comparisonLetter(i)} · {experiment.name} {i === 0 && <span className="text-primary">{t(k + 'base')}</span>}</h3>
              {item ? <>
                <div className="space-y-2 rounded-md bg-background-secondary p-3">
                  {item.turns.map((input, j) => <p key={j} className="whitespace-pre-wrap">{item.turns.length > 1 &&
                    <b className="mr-1">{t(k + 'turn', { number:j + 1 })}</b>}{input}</p>)}
                  {item.context && <p className="whitespace-pre-wrap">{t(k + 'context')} · {item.context}</p>}
                </div>
                <div><span className="text-foreground-muted">{t(k + 'referenceLabel')}</span>
                  <p className="mt-1 whitespace-pre-wrap">{item.reference || '-'}</p></div>
                <div><span className="text-foreground-muted">{t(k + 'actual')}</span>
                  <p className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap">
                    <Output output={item.output} baseline={active === undefined && highlight && i ? row.items[0]?.output : undefined} /></p>
                </div>
                <div className="flex items-center gap-2"><b className="text-xl">{scoreLabel(item, metric)}</b>
                  <span className="text-foreground-muted">{hint(item)}</span></div>
                {reason && <p className="text-foreground-secondary">{reason}</p>}
                {links(i, item)}
              </> : <p>{t(k + 'missing')}</p>}
            </section>;
          })}
        </div>
        {active !== undefined && selected && <>
          <h3 className="font-semibold">{t(k + 'viewEvidence')}</h3>
          <table className="w-full text-left"><tbody>
            {table.metrics.map(m => {
              const result = selected.results.get(m.id);
              const reason = result?.status === 'unscored' ? evaluatorFailureMessage(t, result.failureCode, result.reason) : scoringSummary(result?.evidence);
              return <tr key={m.id} className={'border-t border-border ' + (m.id === metric.id ? 'bg-background-secondary' : '')}>
                <th className="p-3 font-medium" scope="row">{label(m)}</th><td className="p-3">{scoreLabel(selected, m)}</td>
                <td className="p-3 wrap-anywhere">{reason || '-'}</td>
              </tr>;
            })}
          </tbody></table>
          {selected.traceId && <ExecutionTrace projectId={projectId} traceId={selected.traceId} spanId={selected.executionSpanId} />}
        </>}
      </div>
    </DialogContent>
  </Dialog>;
}

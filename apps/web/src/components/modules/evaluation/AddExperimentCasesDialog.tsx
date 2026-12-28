'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient, type Experiment } from '@/lib/api/modules/evaluation/evaluation';
import { createEvaluationRequests } from '@/lib/api/modules/evaluation/evaluation-requests';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { createTraceOperations, type TraceRun } from '@/lib/api/modules/observation/trace-operations';
import { truncateCasePreview } from '@/lib/modules/evaluation/dataset-presentation';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { appendCaseEvidence, appendTraceInput, frozenAppendCandidates, type PickedAppendCase } from '@/lib/modules/evaluation/experiment-append-cases';
import { experimentAgentKey, experimentCandidateHarness, experimentTraceFilters } from '@/lib/modules/evaluation/experiment-agent-choices';
import { experimentSpanOutput, experimentTraceOutput } from '@/lib/modules/evaluation/experiment-reference-import';
import { useInsightRead } from '../../shared/feedback/InsightReadState';
import { useEvaluationMutation } from './useEvaluationMutation';

const api = createExperimentManagementApi();
const datasets = createEvaluationClient();
const requests = createEvaluationRequests();
const traces = createTraceOperations();
const observations = createObservationClient();
const pageSize = 8;
const copy = 'evaluation.experimentManagement.';
const head = 'whitespace-nowrap border-b border-border bg-background-secondary px-2.5 py-2 text-left text-[10.5px] font-semibold text-foreground-muted';
const cell = 'border-b border-border px-2.5 py-2 align-top text-xs text-foreground-secondary';
const field = 'rounded-[7px] border border-input-border bg-input-bg px-2 py-1 text-xs';
type Row = TraceRun & { traceId: string };
type Pick = PickedAppendCase & { error?: string };

export function AddExperimentCasesDialog({ projectId, experiment, needsReference = false, onClose, onAdded }: {
  projectId: string;
  experiment: Experiment;
  needsReference?: boolean;
  onClose: () => void;
  onAdded: (notice: string) => void;
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [page, setPage] = useState(1);
  const [scope, setScope] = useState('main');
  const [agent, setAgent] = useState('');
  const [picked, setPicked] = useState<ReadonlyMap<string, Pick>>(new Map());
  const [expanded, setExpanded] = useState('');
  const [readAttempt, setReadAttempt] = useState(0);
  const pending = useRef(new Map<string, AbortController>());
  const operation = useEvaluationMutation();
  const pinned = experiment.plan.dataset;
  const datasetId = pinned?.id;
  const datasetRevision = pinned?.revision;
  const datasetDigest = pinned?.digest;
  const readDataset = useCallback(async (signal: AbortSignal) => {
    if (!datasetId || !datasetRevision) return;
    const value = await datasets.get(projectId, datasetId, datasetRevision, signal);
    if (value.id !== datasetId || value.revision !== datasetRevision || value.digest !== datasetDigest) {
      throw new Error(t(copy + 'theReturnedDatasetDoesNotMatch'));
    }
    return value;
  }, [projectId, datasetId, datasetRevision, datasetDigest, t]);
  const datasetState = useInsightRead(readDataset, Boolean(pinned));
  const dataset = datasetState?.data;
  const source = experiment.plan.mode === 'score_only' ? experiment.plan.sourceAgent ?? experiment.plan.watch : undefined;
  const bound = source && 'agentName' in source ? source : undefined;
  const boundAgent = source ? bound?.agentName : experiment.listSummary?.agentName;
  const readAgents = useCallback((signal: AbortSignal) => requests.wizardAgents(projectId, signal), [projectId]);
  const agentOptions = useInsightRead(readAgents, !pinned || !!dataset)?.data?.agents;
  const selected = agentOptions?.find(item => experimentAgentKey(experimentCandidateHarness(item), item.name) === agent);
  const boundOption = boundAgent ? agentOptions?.find(item => item.name === boundAgent &&
    (!bound?.agentHarness || experimentCandidateHarness(item) === bound.agentHarness)) : undefined;
  const choice = boundOption ?? selected;
  const filters = useMemo(() => {
    const source = bound ?? (choice && { agentName: choice.name, agentHarness: experimentCandidateHarness(choice),
      traceAgentName: choice.traceAgentName });
    return { scope, view: 'experiment' as const, ...(source ? experimentTraceFilters(source) : { agentName: boundAgent }) };
  }, [bound, boundAgent, choice, scope]);
  const readPage = useCallback((signal: AbortSignal) =>
    traces.page(projectId, filters, page, pageSize, signal, true), [projectId, filters, page, readAttempt]);
  const readCount = useCallback((signal: AbortSignal) => traces.statistics(projectId, filters, signal), [projectId, filters]);
  const ready = !pinned || !!dataset;
  const pageState = useInsightRead(readPage, ready);
  const total = useInsightRead(readCount, ready)?.data?.total;
  const rows = [...new Map((pageState?.data?.items ?? []).flatMap(row => row.traceId ? [[row.executionId, { ...row, traceId: row.traceId }] as const] : [])).values()];
  const totalPages = total === undefined ? undefined : Math.max(1, Math.ceil(total / pageSize));
  const selection = [...picked.values()];
  const evidence = appendCaseEvidence(selection, dataset?.cases);
  const incomplete = selection.some(item => !item.detail || !item.spanId || !item.caseId);
  const unannotated = selection.filter(item => !item.reference.trim()).length;

  useEffect(() => {
    const modal = dialog.current;
    if (!modal) return;
    modal.showModal();
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = 'hidden';
    const loads = pending.current;
    return () => {
      for (const load of loads.values()) load.abort();
      loads.clear();
      modal.close();
      root.style.overflow = overflow;
    };
  }, []);

  function update(executionId: string, change: Partial<Pick>) {
    setPicked(previous => {
      const item = previous.get(executionId);
      return item ? new Map(previous).set(executionId, { ...item, ...change }) : previous;
    });
  }

  async function toggle(row: Row) {
    const { executionId, traceId, spanId: executionSpanId } = row;
    if (operation.busy) return;
    if (picked.has(executionId)) {
      pending.current.get(executionId)?.abort();
      pending.current.delete(executionId);
      setPicked(previous => {
        const next = new Map(previous);
        next.delete(executionId);
        return next;
      });
      if (expanded === executionId) setExpanded('');
      return;
    }
    if (picked.size >= 100 || pending.current.has(executionId)) return;
    const request = new AbortController();
    pending.current.set(executionId, request);
    setPicked(previous => new Map(previous).set(executionId, { traceId, executionSpanId, spanId: '', caseId: '', reference: '' }));
    try {
      const detail = await observations.detail(projectId, traceId, request.signal, executionSpanId);
      if (request.signal.aborted) return;
      if (detail.indexing || detail.traceId !== traceId) {
        update(executionId, { error: t(copy + 'appendTraceUnavailable') });
        return;
      }
      const options = dataset ? frozenAppendCandidates(dataset.cases, appendTraceInput(detail)) : [];
      const frozen = options.length === 1 ? options[0] : undefined;
      const spans = detail.spans.filter(span => experimentSpanOutput(span) != null);
      const span = spans.find(value => value.spanId === detail.rootSpanId) ?? (spans.length === 1 ? spans[0] : undefined);
      update(executionId, { detail, caseId: dataset ? frozen?.id ?? '' : executionId, spanId: span?.spanId ?? '',
        reference: frozen?.expectedOutput ?? '' });
    } catch (failure) {
      if (!request.signal.aborted) update(executionId, { error: errorMessage(failure) });
    } finally {
      if (pending.current.get(executionId) === request) pending.current.delete(executionId);
    }
  }

  return <dialog ref={dialog} aria-labelledby={title}
    className="m-auto w-[min(880px,94vw)] max-w-none overflow-hidden rounded-[14px] border border-border bg-background text-foreground shadow-xl backdrop:bg-black/45"
    onCancel={event => { event.preventDefault(); if (!operation.busy) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget && !operation.busy) onClose(); }}>
    <form className="flex max-h-[88dvh] flex-col" onSubmit={event => {
      event.preventDefault();
      if (!evidence?.length || !ready) return;
      void operation.run('append:' + JSON.stringify(evidence), async (signal, key) => {
        const result = await api.appendCases(projectId, experiment.id, evidence, key, signal);
        if (!signal.aborted) onAdded(t(copy + 'addedCasesAndReused', { added: result.added, reused: result.reused,
          value3: result.evaluating ? t(copy + 'scoringRequested') : '' }));
      });
    }}>
      <header className="flex items-center gap-2.5 border-b border-border px-[18px] py-3.5">
        <h2 id={title} className="text-sm font-semibold">{t(copy + 'addCasesToThisExperiment')}</h2>
        {(boundAgent || total !== undefined) && <span className="text-[11.5px] text-foreground-muted">
          {boundAgent && t(copy + 'appendAgent', { agent: boundOption?.label ?? boundAgent })}{boundAgent && total !== undefined && ' · '}
          {total !== undefined && t(copy + 'appendTraceTotal', { count: total })}
        </span>}
        {experiment.plan.mode === 'score_only' && !experiment.plan.watch && <ChoiceSelect className="h-8 w-36 text-xs" value={scope} label={t('traceFilter.scope')}
          disabled={operation.busy}
          onValueChange={nextValue => { setScope(nextValue); setPage(1); }}>
          <option value="main">{t('traceFilter.rootOnly')}</option>
          <option value="subagent">{t('traceFilter.childOnly')}</option>
        </ChoiceSelect>}
        {!boundAgent && !!agentOptions?.length && <label className="flex items-center gap-1.5 text-xs">
          {t(copy + 'appendFilterAgent')}
          <ChoiceSelect label={t(copy + 'appendFilterAgent')} className="h-8 w-44 text-xs" value={agent} disabled={operation.busy}
            onValueChange={nextValue => { setAgent(nextValue); setPage(1); }}>
            <option value="">{t('common.all')}</option>
            {agentOptions.map(item => {
              const key = experimentAgentKey(experimentCandidateHarness(item), item.name);
              return <option value={key} key={key}>{item.label || item.name}</option>;
            })}
          </ChoiceSelect>
        </label>}
        <Button type="button" size="sm" variant="ghost" className="ml-auto" disabled={operation.busy}
          aria-label={t('common.close')} onClick={onClose}>×</Button>
      </header>
      <div className="border-b border-border bg-background-secondary px-[18px] py-[9px] text-[11.5px] leading-relaxed text-foreground-secondary">
        {t(copy + (experiment.state === 'draft' ? 'appendDraftHint' : 'appendScoringHint'))}
        {!pinned && needsReference && <> {t(copy + 'appendReferenceHint')}</>}
      </div>
      {dataset && <p className="border-b border-border px-[18px] py-[9px] text-xs text-foreground-secondary">
        <Link className="text-primary hover:underline" href={'/dataset/' + encodeURIComponent(dataset.id) + '?revision=' + encodeURIComponent(dataset.revision)}>
          {dataset.name} · v{dataset.revision}
        </Link>{' '}{t(copy + 'appendPinnedHint')} {t('evaluation.experimentWizard.referenceOverrideScope')}
      </p>}
      <div className="min-h-0 overflow-auto overscroll-contain">
        {datasetState?.error || pageState?.error ? <p className="p-5 text-xs text-error" role="alert">
          {errorMessage(datasetState?.error || pageState?.error)}
          {pageState?.error ? <Button type="button" variant="ghost" size="sm" onClick={() => setReadAttempt(value => value + 1)}>
            {t('evaluation.experimentAnalytics.retry')}</Button> : null}
        </p> : !pageState ? <p className="p-7 text-center text-xs text-foreground-muted" role="status">{t('common.loading')}</p>
          : !rows.length ? <p className="p-7 text-center text-xs text-foreground-muted">{t('evaluation.experimentTraceSource.noTraces')}</p>
          : <table className="w-full min-w-[560px] border-collapse">
            <thead className="sticky top-0"><tr>
              <th className={head + ' w-[38px]'} scope="col"><span className="sr-only">{t(copy + 'selectCases')}</span></th>
              <th className={head} scope="col">{t('evaluation.experimentTraceSource.taskInput')}</th>
              {dataset && <th className={head} scope="col">{t(copy + 'casesInThePinnedDataset')}</th>}
              <th className={head + ' w-[240px]'} scope="col">{t('evaluation.experimentAnswers.actualOutput')}</th>
              <th className={head + ' w-[140px]'} scope="col">{t(copy + 'appendTimestamp')}</th>
            </tr></thead>
            <tbody>{rows.map(row => {
              const pick = picked.get(row.executionId);
              const input = pick?.detail ? appendTraceInput(pick.detail) : row.input ?? '';
              const options = dataset ? frozenAppendCandidates(dataset.cases, input) : [];
              const selectable = Boolean(pick || picked.size < 100 && (!dataset || options.length || !row.input || row.isSubagent));
              const spans = pick?.detail?.spans.filter(span => experimentSpanOutput(span) != null) ?? [];
              const chosen = pick?.detail && pick.spanId ? experimentTraceOutput(pick.detail, {
                traceId: row.traceId, revision: pick.detail.revision, spanId: pick.spanId,
              }) : undefined;
              return <Fragment key={row.executionId}>
                <tr className={(selectable ? 'cursor-pointer' : 'opacity-55') + (pick ? ' bg-primary-subtle' : '')}
                  onClick={() => { if (selectable) void toggle(row); }}>
                  <td className={cell + ' text-center'}>
                    <input type="checkbox" checked={!!pick} disabled={!selectable || operation.busy}
                      aria-label={t(copy + 'appendSelectTrace', { input: truncateCasePreview(input, 90) })}
                      className="accent-primary" onClick={event => event.stopPropagation()} onChange={() => void toggle(row)} />
                  </td>
                  <td className={cell + ' text-foreground'} title={input}>{row.isSubagent && <strong>{row.agentName} · </strong>}{truncateCasePreview(input, 90)}</td>
                  {dataset && <td className={cell}>{options.length === 1 ? truncateCasePreview(options[0].input, 32) : options.length
                    ? t(copy + 'appendAmbiguousCase', { count: options.length }) : t(copy + 'appendUnmatchedCase')}</td>}
                  <td className={cell} title={chosen ?? row.output}>{truncateCasePreview(chosen ?? row.output ?? '', 60)}</td>
                  <td className={cell + ' whitespace-nowrap text-[11px]'}>{new Date(row.timestamp).toLocaleString(localeTag, { hour12: false })}</td>
                </tr>
                {pick && <tr><td className={cell} /><td colSpan={dataset ? 4 : 3} className={cell}>
                  {pick.error ? <p className="text-error" role="alert">{pick.error}</p> : !pick.detail
                    ? <p role="status">{t('common.loading')}</p> : <fieldset disabled={operation.busy} className="min-w-0 space-y-2">
                      {dataset && <label className="flex flex-wrap items-center gap-2">
                        {t(copy + 'casesInThePinnedDataset')}
                        <ChoiceSelect label={t(copy + 'casesInThePinnedDataset')} className="h-8 w-full text-xs" value={pick.caseId}
                          onValueChange={nextValue => {
                            const source = options.find(item => item.id === nextValue);
                            update(row.executionId, { caseId: source?.id ?? '', reference: source?.expectedOutput ?? '' });
                          }}>
                          <option value="">{t(copy + 'selectCases')}</option>
                          {options.map(item => <option value={item.id} key={item.id}>{item.input} · {item.id}</option>)}
                        </ChoiceSelect>
                      </label>}
                      <label className="flex flex-wrap items-center gap-2">
                        {t('evaluation.experimentForm.outputSpan')}
                        <ChoiceSelect label={t('evaluation.experimentForm.outputSpan')} className="h-8 w-full text-xs" value={pick.spanId}
                          disabled={!spans.length}
                          onValueChange={nextValue => update(row.executionId, { spanId: nextValue })}>
                          <option value="">{t(spans.length ? 'evaluation.experimentForm.selectAnOutput' : 'evaluation.experimentForm.thisTraceHasNoOutputSpans')}</option>
                          {spans.map(span => <option value={span.spanId} key={span.spanId}>{span.name} · {span.spanId}</option>)}
                        </ChoiceSelect>
                      </label>
                      {expanded === row.executionId ? <div>
                        <label className="block font-semibold">{t(copy + 'referenceAnswer')}
                          <textarea className={field + ' mt-1 block min-h-16 w-full resize-y'} value={pick.reference} maxLength={200000}
                            onChange={event => update(row.executionId, { reference: event.target.value })} />
                        </label>
                        <Button type="button" variant="outline" size="sm" className="mt-1.5" onClick={() => setExpanded('')}>
                          {t('evaluation.experimentAnswers.collapse')}
                        </Button>
                      </div> : <div className="flex items-center gap-2">
                        <span>{t(copy + 'referenceAnswer')} · {pick.reference ? truncateCasePreview(pick.reference, 70) : t('evaluation.experimentAnswers.notAnnotated')}</span>
                        <Button type="button" variant="outline" size="sm" onClick={() => setExpanded(row.executionId)}>
                          {t(copy + (pick.reference ? 'appendEditReference' : 'appendAnnotate'))}
                        </Button>
                      </div>}
                    </fieldset>}
                </td></tr>}
              </Fragment>;
            })}</tbody>
          </table>}
      </div>
      <footer className="flex flex-wrap items-center gap-2.5 border-t border-border px-[18px] py-[11px] text-[11.5px] text-foreground-muted">
        <Button type="button" variant="outline" size="sm" disabled={page <= 1 || operation.busy} onClick={() => setPage(page - 1)}>
          {t(copy + 'appendPreviousPage')}
        </Button>
        <span>{page}{totalPages !== undefined && ' / ' + totalPages}</span>
        <Button type="button" variant="outline" size="sm" disabled={!pageState?.data?.nextCursor || operation.busy} onClick={() => setPage(page + 1)}>
          {t(copy + 'nextPage')}
        </Button>
        <span className="grow" />
        {operation.error && <p role="alert" className="basis-full wrap-anywhere text-error">{operation.error}</p>}
        {!evidence && selection.length > 0 && <span role="status" className="text-warning">
          {t(copy + (incomplete ? 'appendIncomplete' : 'appendDuplicateOrMismatch'))}
        </span>}
        <span aria-live="polite">{t(copy + 'appendSelected', { count: selection.length })}{needsReference && unannotated > 0 &&
          ' · ' + t(copy + 'appendUnannotated', { count: unannotated })}</span>
        <Button type="button" variant="outline" size="sm" disabled={operation.busy} onClick={onClose}>{t('common.cancel')}</Button>
        <Button size="sm" type="submit" disabled={!evidence?.length || operation.busy}>
          {t(copy + (operation.busy ? 'appendSubmitting' : experiment.state === 'draft' ? 'addCasesToThisExperiment' : 'addCases'))}
          {selection.length > 0 && !operation.busy && ' ' + selection.length}
        </Button>
      </footer>
    </form>
  </dialog>;
}

'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, ChevronRight, Circle, CircleAlert, LoaderCircle, Minus } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createBenchmarkClient, type BenchmarkCaseResult, type BenchmarkReport } from '@/lib/api/modules/evaluation/benchmark';
import { createEvaluationClient, type EvaluatorDescriptor, type ExperimentResult } from '@/lib/api/modules/evaluation/evaluation';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import { casePageParams, type ExperimentCasePage } from '@/lib/modules/evaluation/experiment-case-page';
import { averageExperimentScore } from '@/lib/modules/evaluation/experiment-score';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { harborSkillGroup, harborCaseCanRerun, harborCaseFailed, harborCaseInProgress, harborCaseProgress, harborCaseScores, harborReportIsActive, isNativeBenchmarkExperiment } from '@/lib/modules/evaluation/harbor-report';
import { reliabilityClassLabel, reliabilityConditionLabel } from '@/lib/modules/evaluation/harbor-reliability';
import { useI18n } from '@/i18n/provider';
import { evaluationFailureMessage, evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { stateNames } from './BenchmarkResultView';
import { action, box, CaseDetailsLink, cell, ExperimentOverallScore, ExperimentReportPagination, head, pinned, replaceCasePageUrl, scoreText, truncate } from './ExperimentReportPresentation';
import { ReliabilityPanel } from './ReliabilityPanel';
import { useEvaluationMutation } from './useEvaluationMutation';

const api = createBenchmarkClient();
const evaluation = createEvaluationClient();
const management = createExperimentManagementApi();

export function useHarborReport(projectId: string, id: string, page: number, pageSize: number, revision: number,
  caseId?: string, condition?: string, perturbationClass?: string) {
  const [loaded, setLoaded] = useState<{ report: BenchmarkReport; condition?: string; perturbationClass?: string }>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    setError(undefined);
    async function load() {
      try {
        const data = await api.report(projectId, id, { page, pageSize, caseId, condition, class: perturbationClass }, request.signal);
        if (request.signal.aborted) return;
        setLoaded({ report: data, condition, perturbationClass });
        setError(undefined);
        const running = harborReportIsActive(data.status);
        polling = running || Boolean(data.traceLinksPending);
        if (polling) timer = setTimeout(() => void load(), running ? 2000 : 5000);
      } catch (failure) {
        if (request.signal.aborted) return;
        setError(failure);
        if (polling && (!(failure instanceof ApiRequestError) || failure.details.retryable)) {
          timer = setTimeout(() => void load(), 3000);
        }
      }
    }
    void load();
    return () => { request.abort(); clearTimeout(timer); };
  }, [projectId, id, page, pageSize, revision, caseId, condition, perturbationClass]);
  const filterMatches = loaded?.condition === condition && loaded?.perturbationClass === perturbationClass;
  return { report: loaded?.report, filterMatches, error };
}

function HarborExecutionProgress({ item }: { item: BenchmarkCaseResult }) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const title = useId();
  const { label, steps, active, complete, failed, status: caseStatus } = harborCaseProgress(item);
  const Icon = failed ? CircleAlert : complete ? Check : active ? LoaderCircle : caseStatus === 'cancelled' ? Minus : Circle;
  const status = complete ? t('evaluation.experimentWorkspace.completed') :
    label ? t(label) : stateNames(t)[caseStatus];
  const task = item.externalCaseId ?? item.caseId;
  const timing = item.timing;
  const now = timing?.finishedAt ?? Date.now();
  const format = (since: number) => new Intl.NumberFormat(localeTag, { style: 'unit', unit: 'second' })
    .format(Math.max(0, Math.floor((now - since) / 1000)));
  const duration = timing && t(timing.finishedAt === undefined ? 'evaluation.harborReport.elapsed' : 'evaluation.harborReport.totalDuration',
    { duration: format(timing.startedAt) });
  useEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);
  return <>
    <button type="button" aria-label={t('evaluation.harborReport.openProgress', { task })}
      className={`min-w-40 rounded-md text-left ${failed ? 'text-error' : ''}`}
      onClick={() => setOpen(true)}>
      <span className="flex items-center gap-2">
        <Icon aria-hidden="true" className={`size-4 shrink-0 ${active ? 'motion-safe:animate-spin' : ''}`} />
        {status}<ChevronRight aria-hidden="true" className="size-3" />
      </span>
      {duration && <span className="ml-6 block text-xs text-foreground-muted">{duration}</span>}
    </button>
    {open && <dialog ref={dialog} aria-labelledby={title} onClose={() => setOpen(false)}
      className="m-auto max-h-[85vh] w-[calc(100%-2rem)] max-w-[512px] overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-xl backdrop:bg-black/45">
      <header className="mb-3 flex items-center justify-between gap-3">
        <h2 id={title} className="text-base font-semibold">{t('evaluation.experimentAnalytics.progress')}</h2>
        <button type="button" style={action} onClick={() => dialog.current?.close()}>{t('common.close')}</button>
      </header>
      <p className="mb-3 break-words text-sm text-foreground-secondary">{task}</p>
      <p className="flex justify-between gap-3 border-t border-border pt-3 text-sm font-medium">
        {status}{duration && <span className="text-foreground-muted">{duration}</span>}
      </p>
      {item.failure && <p className="mt-2 break-words text-sm text-error">{evaluationFailureMessage(item.failure.code, item.failure.message || item.failure.code, t)}</p>}
      <ol className="mt-3 divide-y divide-border border-t border-border">
        {steps.map(({ stage, state }) => {
          const Step = state === 'completed' ? Check : state === 'running' ? LoaderCircle : state === 'failed' ? CircleAlert : Circle;
          const stageStartedAt = timing?.stageStartedAt;
          return <li key={stage} className="flex items-start gap-3 py-3 text-sm">
            <Step aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${state === 'completed' ? 'text-success' :
              state === 'failed' ? 'text-error' : state === 'running' ? 'motion-safe:animate-spin' : 'text-foreground-muted'}`} />
            <div className="min-w-0 flex-1">
              <div className="flex justify-between gap-3"><span>{t('evaluation.harborReport.stage.' + stage)}</span>
                <span className="text-xs text-foreground-muted">{t('evaluation.harborReport.step.' + state)}</span></div>
              {stage === 'trial' && state !== 'skipped' && state !== 'unreached' && (item.execution.traceId
                ? <Link href={'/trace/' + encodeURIComponent(item.execution.traceId)} target="_blank" rel="noopener noreferrer"
                  className="mt-1 inline-block text-xs text-primary hover:underline">{t('evaluation.harborReport.viewExecutionTrace')}</Link>
                : item.traceStatus && <p className="mt-1 text-xs text-foreground-muted">{t('evaluation.harborReport.traceStatus.' + item.traceStatus)}</p>)}
              {state === 'running' && stageStartedAt !== undefined && <p className="mt-1 text-xs text-foreground-muted">
                {t('evaluation.harborReport.stageDuration', { duration: format(stageStartedAt) })}
              </p>}
            </div>
          </li>;
        })}
      </ol>
    </dialog>}
  </>;
}

function ReliabilityCaseResult({ item }: { item: BenchmarkCaseResult }) {
  const { t } = useI18n();
  const metrics = item.nativeMetrics;
  const reward = metrics && typeof metrics === 'object' && !Array.isArray(metrics)
    ? (metrics as Record<string, unknown>).reward
    : undefined;
  if (item.runStatus !== 'evaluated' || item.evaluation?.status !== 'completed') return null;
  const binaryReward = item.primaryMetric?.key === 'reward' ? item.primaryMetric.value : reward;
  const correct = binaryReward === 0 || binaryReward === 1 ? binaryReward === 1
    : item.outcome === 'pass' || item.outcome === 'fail' ? item.outcome === 'pass' : null;
  if (correct === null) return <span className="text-xs text-foreground-muted">
    {t('evaluation.reliability.notComparable')}
  </span>;
  const label = t(correct ? 'evaluation.reliability.resultPass' : 'evaluation.reliability.resultFail');
  return (
    <span role="img" aria-label={label} title={label}
      style={{ fontSize: 16, fontWeight: 700, color: correct ? 'var(--success)' : 'var(--error)' }}>
      {correct ? '√' : '×'}
    </span>
  );
}

export function HarborExperimentReport({ projectId, id, revision, results, resultsReady, evaluatorKey, initialCasePage, summary, onChanged, onOpenCase }: {
  projectId: string; id: string; revision: number; results: ExperimentResult[]; resultsReady: boolean; evaluatorKey: string;
  initialCasePage?: ExperimentCasePage; summary: (datasetName?: string) => ReactNode; onChanged: () => void;
  onOpenCase?: (caseId: string) => void;
}) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const embedded = Boolean(onOpenCase);
  const [page, setPage] = useState(initialCasePage?.page ?? 1);
  const [limit, setLimit] = useState(initialCasePage?.limit ?? 10);
  const [focus, setFocus] = useState(initialCasePage?.focus);
  const [highlighted, setHighlighted] = useState(initialCasePage?.focus);
  const [retrying, setRetrying] = useState<string>();
  const [descriptors, setDescriptors] = useState<readonly EvaluatorDescriptor[]>([]);
  const focusedRow = useRef<HTMLTableRowElement>(null);
  const operation = useEvaluationMutation();
  const [perturbation, setPerturbation] = useState('');
  const condition = perturbation.startsWith('condition:') ? perturbation.slice('condition:'.length) : undefined;
  const perturbationClass = perturbation.startsWith('class:') ? perturbation.slice('class:'.length) : undefined;
  const { report, filterMatches, error } = useHarborReport(projectId, id, page, limit, revision, undefined, condition, perturbationClass);
  const currentPage = filterMatches && report?.pagination.page === page && report.pagination.pageSize === limit ? report : undefined;
  const lastPage = currentPage && Math.max(1, Math.ceil(currentPage.pagination.total / limit));
  const focusVisible = currentPage?.cases.some(item => item.caseId === focus) ?? false;
  const focusShown = useRef<string | undefined>(undefined);
  useEffect(() => {
    const request = new AbortController();
    void evaluation.listEvaluators(projectId, request.signal).then(({ items }) => {
      if (!request.signal.aborted) setDescriptors(items);
    }, () => {});
    return () => request.abort();
  }, [projectId]);
  useEffect(() => {
    if (lastPage !== undefined && page > lastPage) {
      setPage(lastPage);
      if (!embedded) replaceCasePageUrl({ page: lastPage, limit, focus, cursors: [] });
    }
  }, [page, lastPage, limit, focus, embedded]);
  useEffect(() => {
    if (!focus || !focusVisible || focusShown.current === focus) return;
    focusShown.current = focus;
    focusedRow.current?.scrollIntoView({ block: 'nearest' });
    const timer = setTimeout(() => setHighlighted(undefined), 2500);
    return () => clearTimeout(timer);
  }, [focus, focusVisible]);

  function show(next: number, size = limit) {
    setPage(next);
    setLimit(size);
    setFocus(undefined);
    setHighlighted(undefined);
    if (!embedded) replaceCasePageUrl({ page: next, limit: size, cursors: [] });
  }

  function removeCase(caseId: string, active: boolean) {
    const confirmMessage = active ? 'evaluation.harborReport.stopAndRemoveCase' :
      'evaluation.experimentManagement.removeThisCaseFromTheExperiment';
    if (!window.confirm(t(confirmMessage))) return;
    void operation.run('remove-case-' + caseId, async signal => {
      const result = await management.deleteCase(projectId, id, caseId, signal);
      if (signal.aborted) return;
      if (result.experimentDeleted) router.replace('/experiments');
      else {
        if (caseId === focus) show(page);
        onChanged();
      }
    });
  }
  function skillLabel(group: 'control' | 'skill') {
    const snapshot = harborSkillGroup(report?.agentSkill, group);
    const label = t(group === 'skill' ? 'evaluation.benchmarkSkill.skill' : 'evaluation.benchmarkSkill.control');
    return [report?.agentSkill?.groups.length === 2 ? label : '', snapshot ? 'v' + snapshot.version :
      t('skillWorkbench.workbenchExperiments.withoutSkill')].filter(Boolean).join(' · ');
  }
  const casePage = casePageParams({ page, limit, cursors: [] }).toString();
  const isReliability = Boolean(report?.reliability);
  const experimentScore = !isReliability && resultsReady && report?.status === 'completed'
    ? averageExperimentScore(results) ?? report.metrics.averageScore.value ?? undefined : undefined;

  return <div className="space-y-3.5">
    {summary(report?.benchmark.displayName)}
    {report?.agentSkill && <section className={box + ' space-y-2 p-4 text-sm'}>
      <h2 className="wrap-anywhere font-semibold" title={report.agentSkill.contentSha256}>
        {t('evaluation.benchmarkSkill.label')} · {report.agentSkill.name}
      </h2>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {report.agentSkill.groups.map(row => <span key={row.group}>
          {skillLabel(row.group)}
          {' · '}{t('evaluation.benchmarkSkill.mean', { count: row.scored, score: row.mean?.toFixed(3) ?? '—' })}
        </span>)}
        {report.agentSkill.groups.length > 1 && <strong>{t('evaluation.benchmarkSkill.delta', {
          count: report.agentSkill.pairs, score: report.agentSkill.delta?.toFixed(3) ?? '—',
        })}</strong>}
      </div>
    </section>}
    {report?.reliability
      ? <ReliabilityPanel summary={report.reliability} />
      : !report?.agentSkill && <ExperimentOverallScore total={report?.progress.total} score={experimentScore} />}
    <section className={`${box} overflow-hidden`}>
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2.5">
        <h2 className="text-sm font-semibold">{t('evaluation.experimentAnalytics.caseDetails')}</h2>
        {report?.reliability && <label className="ml-auto flex items-center gap-2 text-xs">
          {t('evaluation.reliability.filterLabel')}
          <select className="max-w-full rounded-md border border-border bg-card px-2 py-1.5" value={perturbation}
            onChange={event => { setPerturbation(event.target.value); show(1); }}>
            <option value="">{t('evaluation.reliability.filterAll')}</option>
            <option value="condition:normal">{reliabilityConditionLabel('normal', undefined, t)}</option>
            {report.reliability.config.classes.map(name => (
              <option key={name} value={'class:' + name}>{reliabilityClassLabel(name, t)}</option>
            ))}
            {report.reliability.conditions.map(({ name }) => (
              <option key={name} value={'condition:' + name}>{reliabilityConditionLabel(name, undefined, t)}</option>
            ))}
          </select>
        </label>}
        {report?.traceLinksPending && <p role="status" className="text-xs text-foreground-muted">{t('evaluation.benchmarkResultView.linkingTraces')}</p>}
      </div>
      {error !== undefined && <p role="alert" className="break-words p-4 text-xs text-error">{evaluationPublicText(errorMessage(error))}</p>}
      {operation.error && <p role="alert" className="break-words p-4 text-xs text-error">{evaluationPublicText(operation.error)}</p>}
      {!currentPage && error === undefined && <p role="status" className="p-4 text-xs text-foreground-muted">{t('evaluation.benchmarkResultView.loadingBenchmarkResults')}</p>}
      {currentPage && focus && !focusVisible && <p role="status" className="border-b border-border px-4 py-2 text-sm text-foreground-secondary">
        {t('evaluation.experimentAnalytics.focusCaseUnavailable')}
      </p>}
      {currentPage?.cases.length ? <div className="overflow-x-auto">
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 960 }}>
          <thead><tr>
            <th scope="col" style={{ ...head, width: 240 }}>{t('evaluation.harborReport.taskIdentifier')}</th>
            {isReliability && <th scope="col" style={{ ...head, width: 150 }}>{t('evaluation.reliability.perturbationColumn')}</th>}
            <th scope="col" style={head}>{t('evaluation.harborReport.taskInstruction')}</th>
            <th scope="col" style={{ ...head, width: 220 }}>{t('evaluation.experimentAnalytics.progress')}</th>
            {isReliability
              ? <th scope="col" style={{ ...head, width: 72, textAlign: 'center' }}>{t('evaluation.reliability.resultColumn')}</th>
              : (['overallScore', 'resultScore', 'trajectoryScore'] as const).map(key =>
                <th key={key} scope="col" style={{ ...head, width: 72 }}>{t('evaluation.experimentAnalytics.' + key)}</th>)}
            <th scope="col" style={{ ...head, ...pinned, zIndex: 2, textAlign: 'center' }}>{t('evaluation.experimentAnalytics.actions')}</th>
          </tr></thead>
          <tbody>{currentPage.cases.map(item => {
            const scores = harborCaseScores(item, results, evaluatorKey, descriptors);
            const active = harborCaseInProgress(item);
            const rel = item.reliability;
            return <tr key={item.caseId} ref={item.caseId === focus ? focusedRow : undefined} style={{
              scrollMarginBlock: 80, background: item.caseId === highlighted ? 'var(--background-secondary)' : undefined,
            }}>
              <td style={cell} className="wrap-anywhere font-mono">{item.externalCaseId ?? item.caseId}
                {item.skillGroup && <div className="text-xs">{skillLabel(item.skillGroup)}</div>}</td>
              {isReliability && (
                <td style={cell} title={rel ? `${rel.condition}${rel.class ? ` · ${rel.class}` : ''}` : undefined}>
                  {rel ? <>
                    <span>{reliabilityConditionLabel(rel.condition, rel.repeat, t)}</span>
                    {rel.class && (
                      <span className="block text-[11px] text-foreground-muted">
                        {reliabilityClassLabel(rel.class, t)}
                      </span>
                    )}
                  </> : '—'}
                </td>
              )}
              <td style={{ ...cell, maxWidth: 320 }} title={item.instruction}>{item.instruction ? truncate(item.instruction, 100) : '—'}</td>
              <td style={cell}><HarborExecutionProgress item={item} /></td>
              {isReliability ? (
                <td style={{ ...cell, textAlign: 'center' }}><ReliabilityCaseResult item={item} /></td>
              ) : <>
                <td style={{ ...cell, fontWeight: 700 }}>{scoreText(scores.overall, localeTag)}</td>
                <td style={cell}>{scoreText(scores.result, localeTag)}</td>
                <td style={cell}>{scoreText(scores.trajectory, localeTag)}</td>
              </>}
              <td style={{ ...cell, ...pinned }}>
                <div className="flex items-center justify-center gap-1.5">
                  <CaseDetailsLink id={id} caseId={item.caseId} casePage={casePage} onOpenCase={onOpenCase}
                    style={{ ...action, color: 'var(--primary)', borderColor: 'var(--primary)' }} />
                  {isNativeBenchmarkExperiment(id) && item.canDelete !== false && !isReliability && report?.agentSkill?.groups.length !== 2 && <button type="button" style={action} className="text-foreground-muted hover:text-foreground disabled:opacity-50"
                    disabled={operation.busy} onClick={() => removeCase(item.caseId, active)}>
                    {t(active ? 'evaluation.experimentList.stopAndDelete' : 'common.delete')}
                  </button>}
                  {harborCaseFailed(item.runStatus) && harborCaseCanRerun(item, currentPage.status) &&
                    <button type="button" style={action} disabled={operation.busy} className="disabled:opacity-50"
                      onClick={() => {
                        setRetrying(item.caseId);
                        void operation.run('retry-case-' + item.caseId, async (signal, key) => {
                          await management.retryCase(projectId, id, item.caseId, key, signal);
                          if (!signal.aborted) onChanged();
                        });
                      }}>{operation.busy && retrying === item.caseId ? t('evaluation.experimentAnalytics.retrying') : t('evaluation.experimentAnalytics.retry')}</button>}
                </div>
              </td>
            </tr>;
          })}</tbody>
        </table>
      </div> : currentPage && <p className="p-4 text-xs text-foreground-muted">{t('evaluation.experimentWorkspace.noScoresYet')}</p>}
      {lastPage !== undefined && <ExperimentReportPagination page={page} limit={limit} total={currentPage?.pagination.total} lastPage={lastPage}
        hasNextPage={page < lastPage} onLimit={size => show(1, size)} onPage={next => show(next)} />}
    </section>
  </div>;
}

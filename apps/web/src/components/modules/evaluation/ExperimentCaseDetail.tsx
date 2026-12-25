/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

import Link from 'next/link';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { createEvaluationClient, type EvaluatorDescriptor, type EvaluatorRef, type Experiment } from '@/lib/api/modules/evaluation/evaluation';
import { readExperimentCase, readExperimentDatasetCase } from '@/lib/api/modules/evaluation/evaluation-details';
import { createExperimentManagementApi, type ExperimentCaseFailure, type ExperimentCaseRow } from '@/lib/api/modules/evaluation/experiment-management';
import { isNativeWorkbenchExperiment } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { ApiRequestError, errorMessage, localizedServiceError } from '@/lib/shared/errors/api-request';
import { casePageParams, type ExperimentCasePage } from '@/lib/modules/evaluation/experiment-case-page';
import { caseExecutionFailure, evaluatorFailureMessage } from '@/lib/modules/evaluation/experiment-case-progress';
import { effectiveExperimentScore, experimentScoreValues, isTrajectoryEvaluator, isTrajectoryExperimentScore } from '@/lib/modules/evaluation/experiment-score';
import { evaluatorLabels } from './EvaluatorCatalog';
import { ExperimentComments } from './ExperimentManagement';
import { ExperimentCaseDiagnosis } from './ExperimentCaseDiagnosis';
import { ExperimentCaseScoreCard, isDiagnosableCaseScore, type CaseScore } from './ExperimentCaseScoreCard';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useInsightRead } from '../../shared/feedback/InsightReadState';
import { useI18n } from '@/i18n/provider';

type ResolvedCase = Awaited<ReturnType<typeof readExperimentCase>>;
type CaseDetail = Omit<ResolvedCase, 'results' | 'item'> & {
  item?: ResolvedCase['item'];
  row?: ExperimentCaseRow;
  results: CaseScore[];
  descriptors: EvaluatorDescriptor[];
};

type DiagnosisSelection = { ids: string[]; busy: boolean; update(id: string, checked: boolean): void };
const maxDiagnosisResults = 30;
export function useCaseDiagnosisSelection(results: readonly CaseScore[], busy: boolean) {
  const [diagnosisIds, setDiagnosisIds] = useState<string[]>();
  const scores = results.filter(isDiagnosableCaseScore);
  const selectedIds = diagnosisIds ?? scores.filter(result => (effectiveExperimentScore(result) ?? Infinity) < 80)
    .slice(0, maxDiagnosisResults).map(result => result.id);
  const selectedScores = scores.filter(result => selectedIds.includes(result.id));
  const selection: DiagnosisSelection = {
    ids: selectedScores.map(result => result.id),
    busy,
    update(resultId, checked) {
      if (busy || checked && selectedScores.length >= maxDiagnosisResults) return;
      setDiagnosisIds(checked ? [...selection.ids, resultId] : selection.ids.filter(id => id !== resultId));
    },
  };
  return { scores, selectedScores, selection, full: selectedScores.length >= maxDiagnosisResults };
}
const api = createEvaluationClient();
const observation = createObservationClient();
const management = createExperimentManagementApi();
const card = { background: 'var(--card-bg)', border: '1px solid var(--card-border)', borderRadius: 10 } as const;
const action = {
  fontSize: 12, color: 'var(--foreground-secondary)', textDecoration: 'none',
  padding: '4px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--background-secondary)',
} as const;

export { action as experimentCaseAction };

export function ExecutionFailureNotice({ failure, jobFailure, label }: {
  failure?: ExperimentCaseFailure; jobFailure?: boolean; label?: string;
}) {
  const { t } = useI18n();
  const copy = 'evaluation.experimentCaseDetail.';
  return <div role="alert" className="mb-3.5 flex flex-wrap items-start gap-x-2.5 gap-y-1 rounded-[9px] border border-error-border bg-error-subtle px-3 py-2.5 text-xs">
    <span className="font-bold text-error">{label ?? t(copy + (jobFailure ? 'experimentExecutionFailed' : 'executionFailed'))}</span>
    <span className="min-w-0 break-words leading-[1.5] text-foreground-secondary [overflow-wrap:anywhere]">
      {evaluatorFailureMessage(t, failure?.code, localizedServiceError(failure?.code ?? '', failure?.message ?? '')) || t(copy + 'failureReasonUnavailable')}
      {failure?.errorId && <> · {t(copy + 'failureErrorId', { errorId: failure.errorId })}</>}
    </span>
    <span className="ml-auto break-all font-mono text-[10.5px] text-error">{failure?.code || 'EXECUTION_FAILED'}</span>
  </div>;
}

export function CaseEvidence({ input, expected, output, referenceContract }: {
  input: string; expected?: string; output?: string; referenceContract?: { title: string; value?: string };
}) {
  const { t } = useI18n();
  const panels = [{ label: t('evaluation.versionAnalysis.taskInput'), value: input }];
  const evidence = referenceContract ? [...panels, { label: referenceContract.title, value: referenceContract.value,
    missing: t('evaluation.harborReport.referenceUnavailable') }] : [...panels,
      { label: t('evaluation.experimentWizard.expectedOutput'), value: expected, missing: t('evaluation.experimentParity.referenceMissing') },
      { label: t('evaluation.experimentManagement.actualOutput'), value: output },
  ];
  return <div className={`mb-4 grid min-w-0 items-stretch gap-3 ${referenceContract
    ? 'lg:grid-cols-2' : 'lg:grid-cols-[minmax(0,0.8fr)_minmax(0,0.8fr)_minmax(0,1.4fr)]'}`}>
    {evidence.map(box => (
      <div key={box.label} className="flex min-w-0 flex-col">
        <h2 style={{ fontSize: 11, fontWeight: 600, color: 'var(--foreground-muted)', marginBottom: 5 }}>{box.label}</h2>
        <div style={{
          ...card, flex: 1, padding: '9px 11px', fontSize: 12, lineHeight: 1.6, minHeight: 58,
          maxHeight: 180, overflowY: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
          color: box.value ? 'var(--foreground)' : 'var(--foreground-muted)',
        }}>{box.value || ('missing' in box && box.missing) || '—'}</div>
      </div>
    ))}
  </div>;
}

function ExperimentReferenceOverride({ dataset, original, catalogSource }: {
  dataset: { id: string; revision: string };
  original: { id: string; expectedOutput: string };
  catalogSource?: { dataset: { id: string; revision: string }; caseId: string };
}) {
  const { t } = useI18n();
  const datasetHref = (asset: typeof dataset, caseId: string) =>
    '/dataset/' + encodeURIComponent(asset.id) + '?' + new URLSearchParams({ revision: asset.revision, case: caseId });
  return <section className="mb-4 rounded-md border border-border bg-card p-3 text-xs">
    <p className="font-medium">{t('evaluation.experimentAnswers.referenceOverrideNotice', { version: dataset.revision })}</p>
    <p className="mt-1 text-foreground-muted">{t('evaluation.experimentWizard.referenceOverrideScope')}</p>
    <details className="mt-2">
      <summary className="cursor-pointer text-primary">{t('evaluation.experimentCaseDetail.originalReferenceDetails')}</summary>
      <div className="mt-2 grid gap-2">
        <Link className="text-primary hover:underline" href={datasetHref(dataset, original.id)}>
          {t('evaluation.experimentCaseDetail.originalReferenceCase')}
        </Link>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-border p-2">
          {original.expectedOutput || t('evaluation.experimentAnswers.originalAnswerEmpty')}
        </pre>
        {catalogSource && <Link className="text-primary hover:underline" href={datasetHref(catalogSource.dataset, catalogSource.caseId)}>
          {t('evaluation.experimentCaseDetail.referenceCatalogSource')}
        </Link>}
      </div>
    </details>
  </section>;
}

type PendingScore = EvaluatorRef & { readonly state: string };

export function ScoreGroup({ projectId, id, title, rows, pending = [], descriptors, trajectory, traceId, onChanged, diagnosis, allowRetry, official, emptyMessage }: {
  projectId: string;
  id: string;
  title: string;
  rows: CaseScore[];
  pending?: readonly PendingScore[];
  descriptors: readonly EvaluatorDescriptor[];
  trajectory: boolean;
  traceId?: string;
  onChanged: () => void;
  diagnosis?: DiagnosisSelection;
  allowRetry?: boolean;
  official?: { card: ReactNode; result?: CaseScore };
  emptyMessage?: string;
}) {
  const { t, localeTag } = useI18n();
  const results = official?.result ? [official.result, ...rows] : rows;
  const scored = experimentScoreValues(results);
  const adjusted = results.filter(result => result.status === 'scored' && typeof result.humanScore === 'number').length;
  const average = scored.length ? scored.reduce((sum, score) => sum + score, 0) / scored.length : undefined;
  const total = rows.length + pending.length + (official ? 1 : 0);
  if (!total && !emptyMessage) return null;
  const labels = evaluatorLabels(t);
  return <section className="mb-3.5 min-w-0 overflow-hidden" style={card}>
    <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-[11px]">
      <h2 className="text-[12.5px] font-semibold">{title}</h2>
      {(rows.length > 0 || pending.length > 0) && <>
        {diagnosis && rows.some(isDiagnosableCaseScore) && <span className="hidden text-[10.5px] text-foreground-muted sm:inline">{t('evaluation.experimentCaseDiagnosis.selectAbove')}</span>}
        <span className="flex-1" />
        <strong className="text-[17px] text-primary">{average?.toLocaleString(localeTag, { maximumFractionDigits: 1 }) ?? '—'}</strong>
        <span className="text-[10.5px] text-foreground-muted">
          {t('evaluation.caseStyle.categoryAverage', { scored: scored.length, total })}
          {adjusted > 0 && ` · ${t('evaluation.caseStyle.adjustedCount', { count: adjusted })}`}
        </span>
      </>}
    </div>
    {total ? <ul className="grid gap-2.5 p-3">
      {official && <li>{official.card}</li>}
      {rows.map(result => {
        const selection = diagnosis && isDiagnosableCaseScore(result) ? {
          checked: diagnosis.ids.includes(result.id),
          disabled: diagnosis.busy || (diagnosis.ids.length >= maxDiagnosisResults && !diagnosis.ids.includes(result.id)),
          select: (checked: boolean) => diagnosis.update(result.id, checked),
        } : undefined;
        return <ExperimentCaseScoreCard key={result.id ?? JSON.stringify([result.evaluator.key, result.evaluator.version])}
          projectId={projectId} id={id} result={result} trajectory={trajectory} traceId={traceId}
          descriptor={descriptors.find(item => item.key === result.evaluator.key && item.version === result.evaluator.version)}
          onChanged={onChanged} diagnosis={selection} allowRetry={allowRetry} />;
      })}
      {pending.map(ref => <li key={JSON.stringify([ref.key, ref.version])}
        className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[9px] border border-border px-[13px] py-[11px]">
        <span className="break-words text-[12.5px] font-semibold">{labels[ref.key]?.name
          ?? descriptors.find(item => item.key === ref.key && item.version === ref.version)?.name ?? ref.key}</span>
        <span className="text-[11px] text-foreground-muted">{t(ref.state === 'pending' || ref.state === 'running'
          ? 'evaluation.experimentCaseDetail.evaluatorState.' + ref.state : 'evaluation.ordinaryCaseProgress.state.' + ref.state)}</span>
      </li>)}
    </ul> : <p className="px-4 py-5 text-center text-xs text-foreground-muted">{emptyMessage}</p>}
  </section>;
}

export function ExperimentCaseDetail({ projectId, id, caseId, returnPage, embeddedExperiment, onBack }: {
  projectId: string; id: string; caseId: string; returnPage?: ExperimentCasePage;
  embeddedExperiment?: Experiment; onBack?: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const operation = useEvaluationMutation();
  const [diagnosisBusy, setDiagnosisBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [detail, setDetail] = useState<CaseDetail>();
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  const [frozenExperiment] = useState(embeddedExperiment);
  const nativeWorkbench = isNativeWorkbenchExperiment(id);

  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function saveCases(cases: Awaited<ReturnType<typeof management.listCases>>, initial?: Omit<CaseDetail, 'row'>) {
      if (request.signal.aborted) return;
      const row = cases.cases.find(item => item.id === caseId);
      const managedResults = cases.results.filter(item => item.caseId === caseId);
      setDetail(previous => {
        const source = initial ?? previous;
        if (!source) return undefined;
        return { ...source, row, results: nativeWorkbench && initial && !managedResults.length ? initial.results : managedResults };
      });
      setError(undefined);
      if (!initial && row?.state === 'failed' && !row.failure && !row.retry?.error) {
        void api.getExperimentReport(projectId, id, request.signal).then(({ job }) => {
          if (!request.signal.aborted) setDetail(previous => previous && { ...previous, job });
        }, showFailure);
      }
      if (row?.state === 'queued' || row?.state === 'running' || row?.progress?.traceLinkPending) {
        timer = setTimeout(() => {
          void management.listCases(projectId, id, { caseId, limit: 1 }, request.signal).then(
            cases => saveCases(cases), showFailure,
          );
        }, row?.progress?.traceLinkPending ? 5000 : 1500);
      }
    }

    function showFailure(failure: unknown) {
      if (!request.signal.aborted) setError(failure);
    }

    const cases = management.listCases(projectId, id, { caseId, limit: 1 }, request.signal);
    const main = frozenExperiment ? { experiment: frozenExperiment, job: undefined, selectedTrace: undefined, results: [] }
      : nativeWorkbench ? api.getExperimentReport(projectId, id, request.signal).then(({ experiment, job, results }) => ({
        experiment, job, selectedTrace: undefined, results: results.filter(result => result.caseId === caseId),
      })) : readExperimentCase(projectId, id, caseId, request.signal, undefined,
        cases.then(result => result.cases.find(row => row.id === caseId), () => undefined));
    void Promise.all([main, cases, api.listEvaluators(projectId, request.signal, false, true)]).then(([result, cases, evaluators]) => saveCases(cases, { ...result, descriptors: evaluators.items }), showFailure);
    return () => { clearTimeout(timer); request.abort(); };
  }, [projectId, id, caseId, refresh, frozenExperiment, nativeWorkbench]);

  const reportPath = '/experiments/' + encodeURIComponent(id);
  const experimentPath = reportPath + '?' + casePageParams({ cursors: [], ...returnPage, focus: caseId });
  const returnQuery = casePageParams(returnPage ?? { cursors: [] });
  const casePath = reportPath + '/cases/' + encodeURIComponent(caseId) + (returnQuery.size ? '?' + returnQuery : '');
  const plan = detail?.experiment.plan;
  const selectedTrace = detail?.selectedTrace ?? (plan?.mode === 'score_only'
    ? plan.evidence.find(entry => entry.caseId === caseId) : undefined);
  const traceIds = [...new Set([
    detail?.row?.traceId, selectedTrace?.traceId, ...(detail?.results.map(result => result.traceId) ?? []),
  ].filter((traceId): traceId is string => Boolean(traceId)))];
  const referenceDataset = plan?.mode === 'score_only' && !plan.comparison ? plan.dataset : undefined;
  const datasetCaseId = detail?.row?.datasetCaseId ?? detail?.row?.id;
  const readBaseline = useCallback((signal: AbortSignal) => referenceDataset && datasetCaseId
    ? readExperimentDatasetCase(projectId, referenceDataset, datasetCaseId, signal) : Promise.resolve(undefined),
  [projectId, referenceDataset, datasetCaseId, refresh]);
  const baseline = useInsightRead(readBaseline, nativeWorkbench && Boolean(referenceDataset && datasetCaseId));
  const original = nativeWorkbench ? baseline?.data : detail?.item;
  const input = detail?.row?.input ?? detail?.item?.input;
  const expected = detail?.row?.expectedOutput ?? selectedTrace?.referenceOutput ?? detail?.item?.expectedOutput;
  const override = referenceDataset && typeof original?.expectedOutput === 'string' && expected !== undefined &&
    expected !== original.expectedOutput ? original : undefined;
  const output = detail?.row?.actualOutput;
  const title = input?.replace(/\s+/g, ' ').trim() ?? '';
  const refreshCase = () => { setError(undefined); setRefresh(count => count + 1); };
  const running = detail?.row?.state === 'queued' || detail?.row?.state === 'running';
  const retryError = detail?.row?.retry?.error;
  const recordedCaseFailure = caseExecutionFailure(detail?.row, detail?.results ?? []);
  const jobFailure = !recordedCaseFailure && detail?.job?.state === 'failed';
  const caseFailure = recordedCaseFailure ??
    (jobFailure && detail?.job?.errorCode ? { code: detail.job.errorCode, errorId: detail.job.errorId } : undefined);
  const isTrajectory = (result: CaseScore) => isTrajectoryExperimentScore(result, detail?.descriptors);
  const pendingEvaluators: PendingScore[] = !nativeWorkbench && detail?.row && plan && plan.mode !== 'benchmark'
    ? plan.evaluators.flatMap(ref => {
      const matches = (entry: EvaluatorRef) => entry.key === ref.key && entry.version === ref.version;
      if (detail.results.some(result => matches(result.evaluator))) return [];
      const tracked = detail.row?.progress?.evaluators.find(matches)?.state;
      const state = running ? tracked === 'running' ? 'running' : tracked === 'failed' ? 'failed' : 'pending'
        : detail.row?.state === 'cancelled' ? 'cancelled'
          : tracked === 'failed' || (tracked === 'running' && detail.row?.state === 'failed') ? 'failed'
            : tracked === 'pending' || detail.row?.notStarted ? 'unreached' : 'unknown';
      return [{ ...ref, state }];
    }) : [];
  const isPendingTrajectory = (ref: EvaluatorRef) => isTrajectoryEvaluator(ref, detail?.descriptors ?? []);
  const { scores: diagnosisScores, selectedScores, selection: diagnosis } = useCaseDiagnosisSelection(detail?.results ?? [], diagnosisBusy);

  return (
    <>
      <div className="mb-3.5 flex flex-wrap items-center gap-3">
        {onBack ? <button type="button" style={action} onClick={onBack}>‹ {t('evaluation.experimentCaseDetail.backToSkillExperiment')}</button>
          : <Link href={experimentPath} style={action}>‹ {t('evaluation.experimentCaseDetail.backToExperiment')}</Link>}
        {title && <span className="max-w-[520px] truncate text-[13px] font-semibold" title={title}>
          {title.length > 60 ? title.slice(0, 60) + '…' : title}
        </span>}
        <span className="flex-1" />
        {detail && <>
          {plan?.mode === 'device_execute_then_score' && plan.collaboration && traceIds.length === 1 &&
            plan.evaluators.every(e => ['preset-team-checks', 'preset-team-valid-ids'].includes(e.key)) &&
            <button type="button" style={action} disabled={running || operation.busy} className="disabled:opacity-50"
              onClick={() => {
                const traceId = traceIds[0];
                void operation.run('team-rescore-' + traceId, async (signal, key) => {
                  const trace = await observation.detail(projectId, traceId, signal);
                  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
                  if (trace.indexing || !root || root.attributes['evaluation.case_id'] !== caseId ||
                    root.attributes['openjiuwen.execution.subject.kind'] !== 'team_leader') {
                    setNotice(t('team.snapshotNotReady'));
                    return;
                  }
                  if (signal.aborted || !window.confirm(t('team.snapshotConfirm', { revision: trace.revision.slice(0, 12) }))) return;
                  const { dataset, evaluators, evaluatorSettings, evaluatorDefaults } = plan;
                  const created = await api.createExperiment(projectId, {
                    name: (t('team.rescore') + ' · ' + caseId + ' · ' + trace.revision.slice(0, 8)).slice(0, 80),
                    plan: { mode: 'score_only', dataset, evaluators, evaluatorSettings, evaluatorDefaults,
                      evidence: [{ caseId, traceId, revision: trace.revision, spanId: root.spanId }] },
                  }, key, signal);
                  await api.startExperiment(projectId, created.id, key + '-start', signal);
                  if (!signal.aborted) router.push('/experiments/' + encodeURIComponent(created.id));
                });
              }}>{t('team.rescore')}</button>}
          {!nativeWorkbench && detail.experiment.state === 'cancelled' && plan?.mode === 'device_execute_then_score' && plan.collaboration
            ? <Link style={action} href={'/experiments/new?reuseFrom=' + encodeURIComponent(id)}>{t('team.reuseCancelled')}</Link>
            : (!nativeWorkbench || detail.row?.comparisonSide) && <button type="button" style={action} disabled={running || operation.busy} className="disabled:opacity-50"
            onClick={() => {
              setNotice('');
              void operation.run('retry', async (signal, key) => {
                await management.retryCase(projectId, id, caseId, key, signal);
                if (!signal.aborted) {
                  setNotice(t('evaluation.experimentManagement.rerunSubmitted'));
                  refreshCase();
                }
              });
            }}>↻ {t('evaluation.experimentManagement.rerunCase')}</button>}
          {onBack && !nativeWorkbench && !(detail.experiment.plan.mode === 'score_only' && detail.experiment.plan.comparison) &&
          <button type="button" style={action} disabled={operation.busy} className="disabled:opacity-50"
            onClick={() => {
              if (!window.confirm(t('evaluation.experimentManagement.removeThisCaseFromTheExperiment'))) return;
              void operation.run('delete-case', async signal => {
                const result = await management.deleteCase(projectId, id, caseId, signal);
                if (signal.aborted) return;
                if (!result.experimentDeleted && onBack) onBack();
                else router.push(result.experimentDeleted ? '/experiments' :
                  reportPath + (returnQuery.size ? '?' + returnQuery : ''));
              });
            }}>{t('evaluation.experimentManagement.removeCase')}</button>}
        </>}
        {plan?.mode === 'device_execute_then_score' && plan.collaboration && <span className="text-xs text-primary">
          {t('team.cluster')} · {t(plan.collaboration.assetRef.kind === 'agent_group' ? 'team.group' : 'team.skill')} · {plan.collaboration.assetRef.name}
        </span>}
        {detail?.row?.progress?.traceLinkPending && <span className="text-xs text-foreground-muted">
          {t('evaluation.experimentWorkspace.traceLinkPending')}
        </span>}
        {nativeWorkbench && !traceIds.length && detail?.row?.actualOutput && detail.row.progress?.phase === 'result' &&
          !detail.row.progress.traceLinkPending && <span className="text-xs text-foreground-muted">
            {t('evaluation.experimentWorkspace.traceLinkMissing')}
          </span>}
        {traceIds.map(traceId => {
          const spanId = selectedTrace?.traceId === traceId ? selectedTrace.executionSpanId ?? selectedTrace.spanId
            : detail?.row?.traceId === traceId ? detail.row.executionSpanId : undefined;
          const span = spanId ? '?' + new URLSearchParams({ spanId }) : '';
          return <Link key={traceId} href={'/trace/' + encodeURIComponent(traceId) + span}
            style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>
            {t(plan?.mode === 'device_execute_then_score' && plan.collaboration ? 'team.trace' : nativeWorkbench ? 'evaluation.experimentWorkspace.viewExecutionTrace' : 'evaluation.experimentWorkspace.viewTrace')} →
          </Link>;
        })}
        {(onBack || error !== undefined) && <Button variant="outline" size="sm" onClick={refreshCase}>{t('evaluation.experimentCaseDetail.refresh')}</Button>}
      </div>
      {notice && <p role="status" className="mb-3 text-xs text-foreground-muted">{notice}</p>}
      {operation.error && <p role="alert" className="mb-3 break-words text-xs text-error">{operation.error}</p>}
      {retryError && <p role="alert" className="mb-3 break-words text-xs text-error">{errorMessage(new ApiRequestError(500, retryError))}</p>}
      {error !== undefined && (
        <div role="alert" className="mb-3 space-y-2 rounded-md border border-border p-4">
          <p className="break-words text-sm text-error">{errorMessage(error)}</p>
          {error instanceof ApiRequestError && error.status === 401 &&
            <Link href={'/login?' + new URLSearchParams({ returnTo: casePath })}
              className="text-sm text-primary hover:underline">{t('evaluation.experimentCaseDetail.connectToProject')}</Link>}
        </div>
      )}
      {!detail && error === undefined && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentCaseDetail.loadingCase')}</p>}
      {detail && <>
        {onBack && <div className="mb-3 flex flex-wrap gap-4 break-words text-xs text-foreground-muted">
          <span>{t('evaluation.experimentCaseDetail.caseId')} <span className="font-mono">{caseId}</span></span>
          {detail.experiment.plan.dataset && <span>{t('evaluation.experimentCaseDetail.datasetVersion')} · {detail.experiment.plan.dataset.revision}</span>}
          {detail.row && <span>{t('evaluation.experimentManagement.runStatus')} · {t('evaluation.experimentWorkspace.' +
            (detail.row.state === 'cancelled' ? 'canceled' : detail.row.state))}</span>}
        </div>}
        {detail.row?.state === 'failed' && !retryError && <ExecutionFailureNotice failure={caseFailure} jobFailure={jobFailure}
          label={detail.row.progress?.phase === 'evaluation' || detail.row.progress?.phase === 'result'
            ? t('evaluation.ordinaryCaseProgress.evaluationFailed') : undefined} />}
        {referenceDataset && override && <ExperimentReferenceOverride dataset={referenceDataset} original={override}
          catalogSource={selectedTrace?.contextSource} />}
        <CaseEvidence input={input ?? ''} expected={expected} output={output} />
        <ScoreGroup projectId={projectId} id={id} title={t('evaluation.customEvaluatorWorkspace.resultEvaluation')}
          rows={detail.results.filter(result => !isTrajectory(result))} descriptors={detail.descriptors}
          pending={pendingEvaluators.filter(ref => !isPendingTrajectory(ref))}
          trajectory={false} traceId={traceIds[0]} onChanged={refreshCase} diagnosis={nativeWorkbench ? undefined : diagnosis} />
        <ScoreGroup projectId={projectId} id={id} title={t('evaluation.customEvaluatorWorkspace.trajectoryEvaluation')}
          rows={detail.results.filter(isTrajectory)} descriptors={detail.descriptors}
          pending={pendingEvaluators.filter(isPendingTrajectory)}
          trajectory traceId={traceIds[0]} onChanged={refreshCase} diagnosis={nativeWorkbench ? undefined : diagnosis} />
        {!detail.results.length && !pendingEvaluators.length && <p className="mb-3.5 p-6 text-center text-xs text-foreground-muted" style={card}>
          {t('evaluation.experimentCaseDetail.thisCaseHasNoScoresYet')}</p>}
        {!nativeWorkbench && <>
          <ExperimentCaseDiagnosis projectId={projectId} id={id} caseId={caseId}
            selected={selectedScores.map(result => ({ id: result.id, evaluator: result.evaluator, displayScore: effectiveExperimentScore(result) }))} completedCount={diagnosisScores.length}
            evidenceAvailable={traceIds.length > 0 || detail.experiment.plan.mode === 'benchmark'}
            evidenceKey={JSON.stringify([input, expected, output, traceIds, selectedScores])} onBusyChange={setDiagnosisBusy} />
          <div className="mt-3.5 px-4 py-3.5" style={card}>
            <ExperimentComments projectId={projectId} id={id} scope={{ caseId }}
              title={t('evaluation.experimentManagement.caseComments')} inline />
          </div>
        </>}
      </>}
    </>
  );
}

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
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { createEvaluationClient, type EvaluatorDescriptor } from '@/lib/api/evaluation';
import { readExperimentCase } from '@/lib/api/evaluation-details';
import { createExperimentManagementApi, type ExperimentCaseRow } from '@/lib/api/experiment-management';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { casePageParams, type ExperimentCasePage } from '@/lib/experiment-case-page';
import { ExperimentComments } from './ExperimentManagement';
import { ExperimentCaseDiagnosis } from './ExperimentCaseDiagnosis';
import { ExperimentCaseScoreCard, type CaseScore } from './ExperimentCaseScoreCard';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';

type CaseDetail = Omit<Awaited<ReturnType<typeof readExperimentCase>>, 'results'> & {
  row?: ExperimentCaseRow;
  results: CaseScore[];
  descriptors: EvaluatorDescriptor[];
};

const api = createEvaluationClient();
const management = createExperimentManagementApi();
const card = { background: 'var(--card-bg)', border: '1px solid var(--card-border)', borderRadius: 10 } as const;
const action = {
  fontSize: 12, color: 'var(--foreground-secondary)', textDecoration: 'none',
  padding: '4px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--background-secondary)',
} as const;

function CaseEvidence({ input, expected, output }: { input: string; expected?: string; output?: string }) {
  const { t } = useI18n();
  return <div className="mb-3.5 grid min-w-0 gap-2.5 sm:grid-cols-3">
    {([
      { label: t('evaluation.versionAnalysis.taskInput'), value: input },
      { label: t('evaluation.experimentCaseDetail.referenceAnswer'), value: expected, missing: t('evaluation.experimentParity.referenceMissing') },
      { label: t('evaluation.experimentAnalytics.output'), value: output },
    ]).map(box => (
      <div key={box.label} className="flex min-w-0 flex-col">
        <h2 style={{ fontSize: 11, fontWeight: 600, color: 'var(--foreground-muted)', marginBottom: 5 }}>{box.label}</h2>
        <div style={{
          ...card, flex: 1, padding: '9px 11px', fontSize: 12, lineHeight: 1.6, minHeight: 58,
          maxHeight: 180, overflowY: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
          color: box.value ? 'var(--foreground)' : 'var(--foreground-muted)',
        }}>{box.value || box.missing || '—'}</div>
      </div>
    ))}
  </div>;
}

function ScoreGroup({ projectId, id, title, rows, descriptors, trajectory, traceId, onChanged }: {
  projectId: string;
  id: string;
  title: string;
  rows: CaseScore[];
  descriptors: EvaluatorDescriptor[];
  trajectory: boolean;
  traceId?: string;
  onChanged: () => void;
}) {
  const { t, localeTag } = useI18n();
  const scored = rows.flatMap(result => result.status === 'scored' ? [result.humanScore ?? result.score] : []);
  const adjusted = rows.filter(result => result.status === 'scored' && typeof result.humanScore === 'number').length;
  const average = scored.length ? scored.reduce((sum, score) => sum + score, 0) / scored.length : undefined;
  if (!rows.length) return null;
  return <section className="mb-3.5 min-w-0 overflow-hidden" style={card}>
    <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-[11px]">
      <h2 className="text-[12.5px] font-semibold">{title}</h2>
      <span className="flex-1" />
      <strong className="text-[17px] text-primary">{average?.toLocaleString(localeTag, { maximumFractionDigits: 1 }) ?? '—'}</strong>
      <span className="text-[10.5px] text-foreground-muted">
        {t('evaluation.caseStyle.categoryAverage', { scored: scored.length, total: rows.length })}
        {adjusted > 0 && ` · ${t('evaluation.caseStyle.adjustedCount', { count: adjusted })}`}
      </span>
    </div>
    <ul className="grid gap-2.5 p-3">
      {rows.map(result => <ExperimentCaseScoreCard key={result.id ?? JSON.stringify([result.evaluator.key, result.evaluator.version])}
        projectId={projectId} id={id} result={result} trajectory={trajectory} traceId={traceId}
        descriptor={descriptors.find(item => item.key === result.evaluator.key && item.version === result.evaluator.version)}
        onChanged={onChanged} />)}
    </ul>
  </section>;
}

export function ExperimentCaseDetail({ projectId, id, caseId, returnPage }: { projectId: string; id: string; caseId: string; returnPage?: ExperimentCasePage }) {
  const { t } = useI18n();
  const router = useRouter();
  const operation = useEvaluationMutation();
  const [diagnosisOpen, setDiagnosisOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [detail, setDetail] = useState<CaseDetail>();
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);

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
        return { ...source, row, results: initial && !managedResults.length ? initial.results : managedResults };
      });
      setError(undefined);
      if (row?.state === 'queued' || row?.state === 'running') {
        timer = setTimeout(() => {
          void management.listCases(projectId, id, { caseId, limit: 1 }, request.signal).then(
            cases => saveCases(cases), showFailure,
          );
        }, 1500);
      }
    }

    function showFailure(failure: unknown) {
      if (!request.signal.aborted) setError(failure);
    }

    void Promise.all([
      readExperimentCase(projectId, id, caseId, request.signal),
      management.listCases(projectId, id, { caseId, limit: 1 }, request.signal),
      api.listEvaluators(projectId, request.signal),
    ]).then(([result, cases, evaluators]) => saveCases(cases, { ...result, descriptors: evaluators.items }), showFailure);
    return () => { clearTimeout(timer); request.abort(); };
  }, [projectId, id, caseId, refresh]);

  const reportPath = '/experiments/' + encodeURIComponent(id);
  const experimentPath = reportPath + '?' + casePageParams({ cursors: [], ...returnPage, focus: caseId });
  const returnQuery = casePageParams(returnPage ?? { cursors: [] });
  const casePath = reportPath + '/cases/' + encodeURIComponent(caseId) + (returnQuery.size ? '?' + returnQuery : '');
  const traceIds = [...new Set([
    detail?.row?.traceId, detail?.selectedTrace?.traceId, ...(detail?.results.map(result => result.traceId) ?? []),
  ].filter((traceId): traceId is string => Boolean(traceId)))];
  const input = detail?.row?.input ?? detail?.item.input;
  const title = input?.replace(/\s+/g, ' ').trim() ?? '';
  const refreshCase = () => { setError(undefined); setRefresh(count => count + 1); };
  const running = detail?.row?.state === 'queued' || detail?.row?.state === 'running';
  const retryError = detail?.row?.retry?.error;
  const isTrajectory = (result: CaseScore) => detail?.descriptors.find(item =>
    item.key === result.evaluator.key && item.version === result.evaluator.version)?.required.includes('trajectory') ?? false;

  return (
    <>
      <div className="mb-3.5 flex flex-wrap items-center gap-3">
        <Link href={experimentPath} style={action}>‹ {t('evaluation.experimentCaseDetail.backToExperiment')}</Link>
        {title && <span className="max-w-[520px] truncate text-[13px] font-semibold" title={title}>
          {title.length > 60 ? title.slice(0, 60) + '…' : title}
        </span>}
        <span className="flex-1" />
        {detail && <>
          <button type="button" style={action} disabled={running || operation.busy} className="disabled:opacity-50"
            onClick={() => {
              setNotice('');
              void operation.run('retry', async (signal, key) => {
                await management.retryCase(projectId, id, caseId, key, signal);
                if (!signal.aborted) {
                  setNotice(t('evaluation.experimentManagement.rerunSubmitted'));
                  refreshCase();
                }
              });
            }}>↻ {t('evaluation.experimentManagement.rerunCase')}</button>
          {!(detail.experiment.plan.mode === 'score_only' && detail.experiment.plan.comparison) &&
          <button type="button" style={action} disabled={operation.busy} className="disabled:opacity-50"
            onClick={() => {
              if (!window.confirm(t('evaluation.experimentManagement.removeThisCaseFromTheExperiment'))) return;
              void operation.run('delete-case', async signal => {
                const result = await management.deleteCase(projectId, id, caseId, signal);
                if (!signal.aborted) router.push(result.experimentDeleted ? '/experiments' : '/experiments/' + encodeURIComponent(id));
              });
            }}>{t('evaluation.experimentManagement.removeCase')}</button>}
          <button type="button" style={action} aria-expanded={diagnosisOpen} aria-controls="experiment-case-diagnosis"
            onClick={() => setDiagnosisOpen(value => !value)}>{t('evaluation.experimentCaseDiagnosis.caseDiagnosis')}</button>
        </>}
        {traceIds.map(traceId => <Link key={traceId} href={'/trace/' + encodeURIComponent(traceId)}
          style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>
          {t('evaluation.experimentWorkspace.viewTrace')} →
        </Link>)}
        <Button variant="outline" size="sm" onClick={refreshCase}>{t('evaluation.experimentCaseDetail.refresh')}</Button>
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
        <div className="mb-3 flex flex-wrap gap-4 break-words text-xs text-foreground-muted">
          <span>{t('evaluation.experimentCaseDetail.caseId')} <span className="font-mono">{caseId}</span></span>
          {detail.experiment.plan.dataset && <span>{t('evaluation.experimentCaseDetail.datasetVersion')} · {detail.experiment.plan.dataset.revision}</span>}
          {detail.row && <span>{t('evaluation.experimentManagement.runStatus')} · {t('evaluation.experimentWorkspace.' +
            (detail.row.state === 'cancelled' ? 'canceled' : detail.row.state))}</span>}
        </div>
        <CaseEvidence input={input ?? ''} expected={detail.row?.expectedOutput ?? detail.selectedTrace?.referenceOutput ?? detail.item.expectedOutput}
          output={detail.row?.actualOutput} />
        <ScoreGroup projectId={projectId} id={id} title={t('evaluation.customEvaluatorWorkspace.resultEvaluation')}
          rows={detail.results.filter(result => !isTrajectory(result))} descriptors={detail.descriptors}
          trajectory={false} traceId={traceIds[0]} onChanged={refreshCase} />
        <ScoreGroup projectId={projectId} id={id} title={t('evaluation.customEvaluatorWorkspace.trajectoryEvaluation')}
          rows={detail.results.filter(isTrajectory)} descriptors={detail.descriptors}
          trajectory traceId={traceIds[0]} onChanged={refreshCase} />
        {!detail.results.length && <p className="mb-3.5 p-6 text-center text-xs text-foreground-muted" style={card}>
          {t('evaluation.experimentCaseDetail.thisCaseHasNoScoresYet')}</p>}
        <ExperimentCaseDiagnosis projectId={projectId} id={id} caseId={caseId} open={diagnosisOpen} />
        <div className="mt-3.5 px-4 py-3.5" style={card}>
          <ExperimentComments projectId={projectId} id={id} scope={{ caseId }}
            title={t('evaluation.experimentManagement.caseComments')} inline />
        </div>
      </>}
    </>
  );
}

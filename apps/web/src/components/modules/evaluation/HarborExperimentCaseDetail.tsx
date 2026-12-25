'use client';

import { isTrajectoryEvaluator } from '@/lib/modules/evaluation/experiment-score';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { createEvaluationClient, type EvaluatorDescriptor, type EvaluatorRef, type ExperimentResult } from '@/lib/api/modules/evaluation/evaluation';
import { createExperimentManagementApi } from '@/lib/api/modules/evaluation/experiment-management';
import type { BenchmarkCaseResult } from '@/lib/api/modules/evaluation/benchmark';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { casePageParams, experimentCaseHref, type ExperimentCasePage } from '@/lib/modules/evaluation/experiment-case-page';
import { harborSkillGroup, harborCaseCanRerun, harborCaseEvidence, harborCaseFailed, harborCaseProgressLabel, harborMetrics, isHarborTrajectoryScore } from '@/lib/modules/evaluation/harbor-report';
import { useI18n } from '@/i18n/provider';
import { evaluationFailureMessage, evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { BenchmarkArtifactItem, BenchmarkCaseDetails, stateNames, verdictNames } from './BenchmarkResultView';
import { CaseEvidence, ExecutionFailureNotice, experimentCaseAction, ScoreGroup, useCaseDiagnosisSelection } from './ExperimentCaseDetail';
import { ExperimentCaseDiagnosis } from './ExperimentCaseDiagnosis';
import type { DiagnosableCaseScore } from './ExperimentCaseScoreCard';
import { useHarborReport } from './HarborExperimentReport';
import { ReliabilityEvidenceCard } from './ReliabilityPanel';
import { ExperimentBackButton, truncate } from './ExperimentReportPresentation';
import { useEvaluationMutation } from './useEvaluationMutation';
import { ExperimentComments } from './ExperimentManagement';

const evaluation = createEvaluationClient();
const management = createExperimentManagementApi();

function HarborScoreCard({ projectId, item, name, diagnosis, adjustment, onDiagnosis }: {
  projectId: string; item: BenchmarkCaseResult; name: string; diagnosis?: { checked: boolean; disabled: boolean };
  adjustment?: ExperimentResult;
  onDiagnosis: (checked: boolean) => void;
}) {
  const { t, localeTag } = useI18n();
  const verdicts = verdictNames(t);
  const metrics = item.runStatus === 'evaluated' ? harborMetrics(item, localeTag, { ...verdicts, yes: t('evaluation.datasetParity.yes'), no: t('evaluation.datasetParity.no') }) : [];
  const verdict = item.outcome;
  const progress = harborCaseProgressLabel(item);
  const label = item.runStatus === 'evaluated' && verdict && verdict !== 'unknown' ? verdicts[verdict] :
    progress ? t(progress) : stateNames(t)[item.runStatus];
  const tone = item.runStatus !== 'evaluated' ? (harborCaseFailed(item.runStatus) ? 'bg-error-subtle text-error' : 'bg-background-secondary text-foreground-muted') :
    verdict === 'pass' ? 'bg-success-subtle text-success' :
    verdict === 'fail' ? 'bg-error-subtle text-error' : verdict === 'warn' ? 'bg-warning-subtle text-warning' : 'bg-background-secondary text-foreground-muted';
  const formatScore = (value?: number | null) => value?.toLocaleString(localeTag, { maximumFractionDigits: 2 });
  const score = formatScore(adjustment?.humanScore ?? item.score);
  const { archive, reliabilityArtifacts } = harborCaseEvidence(item);

  return <div className="overflow-hidden rounded-[9px] border border-border">
        <div className="flex flex-wrap items-center gap-[7px] border-b border-border px-[13px] py-[11px]">
          {diagnosis && <input type="checkbox"
            aria-label={t('evaluation.experimentCaseDiagnosis.includeEvaluator', { name })}
            className="size-4 accent-primary" disabled={diagnosis.disabled} checked={diagnosis.checked}
            onChange={event => onDiagnosis(event.target.checked)} />}
          <h3 className="text-[12.5px] font-semibold">{name}</h3>
          <div className="ml-auto flex flex-wrap items-center gap-3 text-xs">
            <span className={`rounded-full px-2 py-0.5 font-medium ${tone}`}>{label}</span>
            {item.runStatus === 'evaluated' && <span className="text-foreground-secondary">
              {score === undefined ? t('evaluation.harborReport.noScore') : <>{t('evaluation.harborReport.caseScore')}{' '}
                <strong className="text-foreground tabular-nums">{score} / 100</strong></>}
            </span>}
          </div>
        </div>
        <div className="grid gap-3 px-3 py-3 empty:hidden">
          {item.agentIssue && <p className="text-sm text-foreground-secondary">{t('evaluation.harborReport.agentIssue.' + item.agentIssue)}</p>}
          {metrics.length > 0 && <dl className="grid gap-1 text-sm">
            {metrics.map(metric => <div key={metric.key} className="flex flex-wrap items-baseline gap-x-2">
              <dt className="text-foreground-secondary">{metric.label}</dt><dd className="font-semibold">{metric.text}</dd>
            </div>)}
          </dl>}
          {typeof adjustment?.humanScore === 'number' && <p className="text-xs text-foreground-muted">
            {t('evaluation.caseStyle.adjustedFrom', { score: formatScore(item.score) ?? '—' })}
          </p>}
          {item.reliability && <ReliabilityEvidenceCard reliability={item.reliability} />}
          {(archive || reliabilityArtifacts.length > 0) && (
            <ul className="divide-y divide-border" aria-label={t('evaluation.harborReport.caseEvidenceDownloads')}>
              {archive && <BenchmarkArtifactItem projectId={projectId} artifact={archive}
                evaluationId={item.evaluation?.evaluationId} downloadOnly={t('evaluation.harborReport.downloadEvidence')} />}
              {reliabilityArtifacts.map(artifact => (
                <BenchmarkArtifactItem key={artifact.artifactId} projectId={projectId} artifact={artifact}
                  evaluationId={item.evaluation?.evaluationId} />
              ))}
            </ul>
          )}
        </div>
  </div>;
}

export function BenchmarkExperimentCaseDetail({ projectId, id, caseId, returnPage = { cursors: [] }, onBack }: {
  projectId: string; id: string; caseId: string; returnPage?: ExperimentCasePage; onBack?: () => void;
}) {
  const { t } = useI18n();
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [scoring, setScoring] = useState<{ results: ExperimentResult[]; evaluators: EvaluatorRef[] }>();
  const [additionalError, setAdditionalError] = useState<unknown>();
  const [descriptors, setDescriptors] = useState<readonly EvaluatorDescriptor[]>();
  const [diagnosisBusy, setDiagnosisBusy] = useState(false);
  const operation = useEvaluationMutation();
  const { report, error } = useHarborReport(projectId, id, 1, 1, revision, caseId);
  const item = report?.cases.find(row => row.caseId === caseId);
  const skillSnapshot = item?.skillGroup && harborSkillGroup(report?.agentSkill, item.skillGroup);
  const status = report?.status;
  const isHarbor = report?.benchmark.key === 'harbor';
  const evaluatorKey = isHarbor ? report.benchmark.evaluatorKey : undefined;
  const runId = item?.execution.runId;
  const evaluationId = item?.evaluation?.evaluationId;
  const runStatus = item?.runStatus;
  const linksPending = report?.traceLinksPending;
  const traceId = item?.execution.traceId;
  useEffect(() => {
    if (!isHarbor) return;
    const request = new AbortController();
    void evaluation.listEvaluators(projectId, request.signal).then(({ items }) => {
      if (!request.signal.aborted) setDescriptors(items);
    }, () => {});
    return () => request.abort();
  }, [projectId, isHarbor]);
  useEffect(() => {
    if (!evaluatorKey || !runId) return;
    const request = new AbortController();
    setAdditionalError(undefined);
    void evaluation.getExperimentReport(projectId, id, request.signal).then(({ experiment, results }) => {
      if (!request.signal.aborted) setScoring({ results: results.filter(result => result.caseId === caseId),
        evaluators: experiment.plan.mode === 'benchmark' ? experiment.plan.additionalEvaluators ?? [] : [] });
    }, failure => {
      if (!request.signal.aborted) setAdditionalError(failure);
    });
    return () => request.abort();
  }, [projectId, id, caseId, revision, status, evaluatorKey, runId, runStatus, evaluationId, linksPending, traceId]);

  const casePath = experimentCaseHref(id, caseId, casePageParams(returnPage).toString());
  const title = isHarbor && item?.instruction ? truncate(item.instruction, 60) : item?.externalCaseId ?? item?.caseId;
  const canRerun = Boolean(item && status && harborCaseCanRerun(item, status));
  const historical = item?.execution.submissionSource === 'legacy';
  const results = scoring?.results ?? [];
  const officialHistory = historical && evaluationId ? results.find(result => result.evaluator.key === evaluatorKey) : undefined;
  const additional = results.filter(result => result.evaluator.key !== evaluatorKey);
  const official: DiagnosableCaseScore | undefined = evaluationId && evaluatorKey && item?.runStatus === 'evaluated' && item.score !== null
    ? { ...(officialHistory?.status === 'scored' && officialHistory), id: evaluationId, caseId, evaluator: { key: evaluatorKey, version: '1' }, status: 'scored',
      score: item.score, minimum: 0, maximum: 100, traceId: traceId ?? undefined } : undefined;
  const diagnosis = useCaseDiagnosisSelection(official ? [official, ...additional] : additional, diagnosisBusy);
  const officialChecked = official ? diagnosis.selection.ids.includes(official.id) : false;
  const refresh = () => { setScoring(undefined); setRevision(value => value + 1); };

  function rerun() {
    if (!canRerun) return;
    setNotice('');
    void operation.run('retry-case', async (signal, key) => {
      await management.retryCase(projectId, id, caseId, key, signal);
      if (signal.aborted) return;
      setNotice(t('evaluation.experimentManagement.rerunSubmitted'));
      refresh();
    });
  }

  const trajectory = (result: ExperimentResult) => isHarborTrajectoryScore(result, descriptors ?? []);
  const expectsTrajectory = scoring?.evaluators.some(ref => isTrajectoryEvaluator(ref, descriptors ?? []));
  const trajectoryPlaceholder = scoring && (descriptors || !scoring.evaluators.length)
    ? t(expectsTrajectory ? 'evaluation.harborReport.waitingForTrajectoryScores' : 'evaluation.harborReport.noTrajectoryEvaluator') : undefined;
  return <>
    <div className="mb-3 flex flex-wrap items-center gap-3">
      <ExperimentBackButton fromCase={{ id, caseId, returnPage }} onBack={onBack} />
      {title && <span className="max-w-[min(100%,520px)] truncate text-[13px] font-semibold" title={item?.instruction}>{title}</span>}
      {report && !isHarbor && <span className="break-words text-xs text-foreground-muted">{evaluationPublicText(report.benchmark.displayName)}</span>}
      <span className="flex-1" />
      {isHarbor && item && item.execution.submissionSource !== 'imported' && <button type="button" style={experimentCaseAction}
        className="disabled:opacity-50" disabled={!canRerun || operation.busy}
        onClick={rerun}>↻ {t('evaluation.harborReport.rerunCase')}</button>}
      {traceId ? <Link href={'/trace/' + encodeURIComponent(traceId)} className="text-xs text-primary hover:underline">
        {t(isHarbor ? 'evaluation.harborReport.viewExecutionTrace' : 'evaluation.benchmarkResultView.viewTrace')} →
      </Link> : item?.traceStatus && <span className="text-xs text-foreground-muted">{t('evaluation.harborReport.traceStatus.' + item.traceStatus)}</span>}
    </div>
    {notice && <p role="status" className="mb-3 text-xs text-foreground-muted">{notice}</p>}
    {operation.error && <p role="alert" className="mb-3 break-words text-xs text-error">{evaluationPublicText(operation.error)}</p>}
    {error !== undefined && <div role="alert" className="mb-3 space-y-2 rounded-md border border-border p-4">
      <p className="break-words text-sm text-error">{evaluationPublicText(errorMessage(error))}</p>
      {error instanceof ApiRequestError && error.status === 401 && <Link href={'/login?' + new URLSearchParams({ returnTo: casePath })}
        className="text-sm text-primary hover:underline">{t('evaluation.experimentCaseDetail.connectToProject')}</Link>}
    </div>}
    {!report && error === undefined && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentCaseDetail.loadingCase')}</p>}
    {report && !item && <p role="alert" className="text-sm text-error">{t('web.errors.evaluationDetails.experimentCaseNotFound')}</p>}
    {item && report && !isHarbor && <BenchmarkCaseDetails projectId={projectId} experimentId={id} item={item}
      evaluatorKey={report.benchmark.evaluatorKey} casePath={casePath} />}
    {item && report && isHarbor && <>
      {item.skillGroup && report.agentSkill && <div className="mb-3 break-all rounded-md border border-border p-3 text-sm">
        <strong>{report.agentSkill.name}</strong>
        {report.agentSkill.groups.length === 2 && <> · {t(item.skillGroup === 'skill' ? 'evaluation.benchmarkSkill.skill' : 'evaluation.benchmarkSkill.control')}</>}
        {' · '}{skillSnapshot ? 'v' + skillSnapshot.version : t('evaluation.skillExperiments.withoutSkill')}
        {item.runStatus === 'evaluated' && <> · {t('evaluation.benchmarkSkill.verified')}</>}
        {skillSnapshot?.contentSha256 && <div className="mt-1 font-mono text-xs text-foreground-muted">SKILL.md SHA-256 · {skillSnapshot.contentSha256}</div>}
      </div>}
      {harborCaseFailed(item.runStatus) && <ExecutionFailureNotice
        failure={item.failure ? { code: evaluationPublicText(item.failure.code), message: item.failure.message
          ? evaluationFailureMessage(item.failure.code, item.failure.message, t) : undefined } : undefined}
        label={stateNames(t)[item.runStatus]} />}
      <CaseEvidence input={item.instruction ?? ''} referenceContract={{ title: t('evaluation.harborReport.referenceContract'),
        value: t('evaluation.harborReport.referenceDescription') }} />
      <ScoreGroup projectId={projectId} id={id} title={t('evaluation.customEvaluatorWorkspace.resultEvaluation')}
        rows={additional.filter(result => !trajectory(result))} descriptors={descriptors ?? []} trajectory={false}
        traceId={traceId ?? undefined} onChanged={refresh} diagnosis={diagnosis.selection} allowRetry={!historical}
        official={{ result: official ?? results.find(result => result.evaluator.key === evaluatorKey),
          card: <HarborScoreCard key={item.execution.runId} projectId={projectId} item={item}
            name={t('evaluation.experimentDataset.evaluatorName', { name: evaluationPublicText(report.benchmark.displayName) })}
            adjustment={officialHistory}
            diagnosis={official && { checked: officialChecked, disabled: diagnosisBusy || diagnosis.full && !officialChecked }}
            onDiagnosis={checked => { if (official) diagnosis.selection.update(official.id, checked); }} /> }} />
      {historical && evaluationId && <div className="mb-3.5 rounded-[10px] border border-border bg-card px-4 py-3.5">
        <ExperimentComments projectId={projectId} id={id} scope={{ resultId: evaluationId }} inline title={t('evaluation.experimentManagement.resultComments')} />
      </div>}
      {additionalError !== undefined && <p role="alert" className="mb-3 break-words text-xs text-error">{errorMessage(additionalError)}</p>}
      <ScoreGroup projectId={projectId} id={id} title={t('evaluation.customEvaluatorWorkspace.trajectoryEvaluation')}
        rows={additional.filter(trajectory)} descriptors={descriptors ?? []} trajectory traceId={traceId ?? undefined} onChanged={refresh}
        diagnosis={diagnosis.selection} allowRetry={!historical} emptyMessage={trajectoryPlaceholder} />
      <ExperimentCaseDiagnosis projectId={projectId} id={id} caseId={caseId} returnTo={casePath} selected={diagnosis.selectedScores}
        completedCount={diagnosis.scores.length} evidenceAvailable={Boolean(traceId || item.submissions.length || item.evidenceArtifacts.length)}
        evidenceKey={JSON.stringify([item.execution.runId, evaluationId, traceId])} onBusyChange={setDiagnosisBusy} />
      <div className="mt-3.5 rounded-[10px] border border-border bg-card px-4 py-3.5">
        <ExperimentComments projectId={projectId} id={id} scope={{ caseId }} inline title={t('evaluation.harborReport.caseComments')} />
      </div>
    </>}
  </>;
}

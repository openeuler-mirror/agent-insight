'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { formatMetric, InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { useEvaluationMutation } from '@/components/evaluation/useEvaluationMutation';
import { Button } from '@/components/ui/button';
import { createSkillWorkbenchClient } from '@/lib/api/skill-workbench';
import { createWorkbenchEvaluationApi, type WorkbenchAsset, type WorkbenchStaticEvaluation } from '@/lib/api/workbench-evaluation';

const api = createWorkbenchEvaluationApi();
const workbench = createSkillWorkbenchClient();
const gateLabels = (t: Translate) => ({
  not_started: t('skillWorkbench.workbenchStaticQuality.awaitingEvaluation'), running: t('skillWorkbench.workbenchStaticQuality.evaluationInProgress'), failed: t('skillWorkbench.workbenchStaticQuality.evaluationFailed'),
  stale: t('skillWorkbench.workbenchStaticQuality.contentsChangedReevaluationRequired'), blocked: t('skillWorkbench.workbenchStaticQuality.qualityGateFailed'), passed: t('skillWorkbench.workbenchStaticQuality.qualityGatePassed'),
});

export function WorkbenchStaticQuality({ projectId, name, version, sessionId, workbenchSessionId, savedRepairTask, onChanged }: WorkbenchAsset & {
  projectId: string;
  workbenchSessionId: string;
  savedRepairTask?: { resultId?: string | null; targetRef?: string | null; status: string };
  onChanged: () => void;
}) {
  const { localeTag, t } = useI18n();
  const [revision, setRevision] = useState(0);
  const [runOverview, setRunOverview] = useState<WorkbenchStaticEvaluation>();
  const [started, setStarted] = useState(false);
  const read = useCallback((signal: AbortSignal) => api.staticEvaluation(projectId, { name, version, sessionId }, signal),
    [projectId, name, version, sessionId, revision]);
  const result = useInsightRead(read);
  const overview = result?.data ?? runOverview;
  const evaluation = overview?.evaluation;
  const mutation = useEvaluationMutation();
  const repair = useEvaluationMutation();
  const [repairRun, setRepairRun] = useState<{ evaluationId: string; optSessionId: string }>();
  const savedRepair = savedRepairTask?.targetRef === evaluation?.id && savedRepairTask?.resultId
    ? { optSessionId: savedRepairTask.resultId, evaluationId: savedRepairTask.targetRef }
    : undefined;
  const repairSettledWithError = savedRepair && ['failed', 'cancelled'].includes(savedRepairTask?.status ?? '');
  const currentRepair = repairSettledWithError ? undefined
    : savedRepair ?? (repairRun?.evaluationId === evaluation?.id ? repairRun : undefined);

  useEffect(() => {
    if (!result?.data) return;
    if (result.data.gate.state === 'running') {
      const timer = window.setTimeout(() => setRevision(value => value + 1), 2000);
      return () => window.clearTimeout(timer);
    }
    if (started) {
      setStarted(false);
      onChanged();
    }
  }, [onChanged, result, started]);

  const running = overview?.gate.state === 'running' || started;
  return <section className="space-y-3 rounded-md border border-border p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{t('skillWorkbench.workbenchStaticQuality.staticQualityEvaluation')}</h3>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => setRevision(value => value + 1)}>{t('skillWorkbench.workbenchStaticQuality.refreshEvaluation')}</Button>
        <Button size="sm" disabled={!overview || running || mutation.busy || repair.busy} onClick={() => void mutation.run(
          JSON.stringify([overview?.contentHash, Boolean(evaluation)]), async (signal, key) => {
            const response = await api.runStaticEvaluation(projectId, { name, version, sessionId }, Boolean(evaluation), key, signal);
            if (signal.aborted) return;
            setRunOverview(response.overview);
            setStarted(response.kind === 'running');
            setRevision(value => value + 1);
            onChanged();
          })}>{evaluation ? t('skillWorkbench.workbenchStaticQuality.reevaluate') : t('skillWorkbench.workbenchStaticQuality.startEvaluation')}</Button>
      </div>
    </div>
    <InsightReadState state={result} loading={t('skillWorkbench.workbenchStaticQuality.loadingStaticQualityResults')} />
    {(mutation.error || repair.error) && <p role="alert" className="break-words text-sm text-error">{mutation.error || repair.error}</p>}
    {overview && <>
      <p className="text-sm" role="status">{gateLabels(t)[overview.gate.state]}{' ' + t('skillWorkbench.workbenchStaticQuality.highPriorityIssues') + ' '}{overview.gate.highIssueCount}{' ' + t('skillWorkbench.workbenchExperiments.items')}</p>
      {overview.gate.message && <p className="text-sm text-foreground-muted">{overview.gate.message}</p>}
      {overview.gate.state === 'blocked' && overview.gate.highIssueCount > 0 && evaluation && <div className="space-y-2 rounded-md border border-border p-3 text-sm">
        <p>{t('skillWorkbench.workbenchStaticQuality.generateARepairCandidateUsingThisEvaluationAnd')}</p>
        {currentRepair ? <Link className="text-primary hover:underline" href={`/skill-opt/${encodeURIComponent(name)}/${version}?` +
          new URLSearchParams({ sessionId: currentRepair.optSessionId, workbenchSessionId })}>{t('skillWorkbench.workbenchStaticQuality.openRepairSession')}</Link> :
          <Button type="button" size="sm" disabled={repair.busy || running || mutation.busy} onClick={() => void repair.run(evaluation.id, async (signal, key) => {
            const result = await workbench.repairStaticQuality(projectId, workbenchSessionId, evaluation.id, key, signal);
            if (signal.aborted) return;
            setRepairRun({ evaluationId: evaluation.id, optSessionId: result.optSessionId });
            onChanged();
          })}>{repair.busy ? t('skillWorkbench.workbenchStaticQuality.startingRepair') : t('skillWorkbench.workbenchStaticQuality.fixHighRiskIssuesWithAi', { highIssueCount: overview.gate.highIssueCount })}</Button>}
      </div>}
    </>}
    {evaluation && <>
      <p className="text-sm text-foreground-muted">{new Date(evaluation.ranAt).toLocaleString(localeTag)} · {formatMetric(evaluation.durationMs, ' ms', localeTag)}</p>
      {(evaluation.status === 'failed' || evaluation.errorMessage) && <p role="alert" className="break-words text-sm text-error">
        {evaluation.errorMessage || t('skillWorkbench.workbenchStaticQuality.evaluationFailed2')} · {evaluation.errorCode || 'WORKBENCH_STATIC_EVALUATION_FAILED'}
        {evaluation.errorId && t('skillWorkbench.skillWorkbench.errorId', { errorId: evaluation.errorId })}
      </p>}
      <dl className="grid gap-2 sm:grid-cols-2">
        {Object.entries(evaluation.scores.scores ?? {}).map(([dimension, score]) => <div className="rounded-md border border-border p-2 text-sm" key={dimension}>
          <dt>{dimension}</dt><dd>{formatMetric(score, '', localeTag)}</dd>
          {evaluation.scores.comments?.[dimension] && <dd className="break-words text-foreground-muted">{evaluation.scores.comments[dimension]}</dd>}
        </div>)}
      </dl>
      {evaluation.issues.length > 0 && <ul className="space-y-2" aria-label={t('skillWorkbench.workbenchStaticQuality.issuesFoundByStaticEvaluation')}>
        {evaluation.issues.map(issue => <li key={issue.id} className="rounded-md border border-border p-2 text-sm">
          <details>
            <summary className="cursor-pointer break-words">{issue.severity} · {issue.dimension} · {issue.summary}</summary>
            {issue.evidence && <pre className="mt-2 whitespace-pre-wrap break-words">{issue.evidence}</pre>}
            {issue.reasoning && <p className="mt-2 break-words">{issue.reasoning}</p>}
            {issue.suggestedFix && <p className="mt-2 break-words">{issue.suggestedFix}</p>}
          </details>
        </li>)}
      </ul>}
    </>}
  </section>;
}

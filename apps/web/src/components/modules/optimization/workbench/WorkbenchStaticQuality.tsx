'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { AlertTriangle, CheckCircle2, Loader2, Play, ShieldCheck, WandSparkles } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { formatMetric, InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { useEvaluationMutation } from '@/components/modules/evaluation/useEvaluationMutation';
import { Button } from '@/components/shared/ui/button';
import { createSkillWorkbenchClient } from '@/lib/api/modules/optimization/skill-workbench';
import { createWorkbenchEvaluationApi, type WorkbenchAsset, type WorkbenchStaticEvaluation } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { localizedServiceError } from '@/lib/shared/errors/api-request';
import { cn } from '@/lib/shared/utils';

const api = createWorkbenchEvaluationApi();
const workbench = createSkillWorkbenchClient();
const gateLabels = (t: Translate) => ({
  not_started: t('skillWorkbench.workbenchStaticQuality.awaitingEvaluation'), running: t('skillWorkbench.workbenchStaticQuality.evaluationInProgress'), failed: t('skillWorkbench.workbenchStaticQuality.evaluationFailed'),
  stale: t('skillWorkbench.workbenchStaticQuality.contentsChangedReevaluationRequired'), blocked: t('skillWorkbench.workbenchStaticQuality.qualityGateFailed'), passed: t('skillWorkbench.workbenchStaticQuality.qualityGatePassed'),
});
const gateTones: Record<WorkbenchStaticEvaluation['gate']['state'], string> = {
  not_started: 'border-warning-border bg-warning-subtle text-warning',
  running: 'border-warning-border bg-warning-subtle text-warning',
  failed: 'border-error-border bg-error-subtle text-error',
  stale: 'border-warning-border bg-warning-subtle text-warning',
  blocked: 'border-error-border bg-error-subtle text-error',
  passed: 'border-success-border bg-success-subtle text-success',
};
const checkingSteps = [
  'skillWorkbench.workbenchStaticQuality.checkFiles',
  'skillWorkbench.workbenchStaticQuality.checkStructure',
  'skillWorkbench.workbenchStaticQuality.checkSecurity',
  'evaluation.skillStatic.modelReview',
  'skillWorkbench.workbenchStaticQuality.summarizeFindings',
];

export function WorkbenchStaticQuality({ projectId, name, version, sessionId, workbenchSessionId, savedRepairTask, onChanged, toolbar }: WorkbenchAsset & {
  projectId: string;
  workbenchSessionId?: string;
  savedRepairTask?: { resultId?: string | null; targetRef?: string | null; status: string };
  onChanged?: () => void;
  toolbar?: {
    onOpenEvaluation?: () => void;
    allowPublishWithoutEvaluation: boolean;
    publishingDisabled: boolean;
    publish: () => void;
  };
}) {
  const { t } = useI18n();
  const [revision, setRevision] = useState(0);
  const [runOverview, setRunOverview] = useState<WorkbenchStaticEvaluation>();
  const [started, setStarted] = useState(false);
  const read = useCallback((signal: AbortSignal) => api.staticEvaluation(projectId, { name, version, sessionId }, signal),
    [projectId, name, version, sessionId, revision]);
  const result = useInsightRead(read, true, JSON.stringify([projectId, name, version, sessionId]));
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
    if (!result?.data || result.retained) return;
    if (result.data.gate.state === 'running') {
      const timer = window.setTimeout(() => setRevision(value => value + 1), 2000);
      return () => window.clearTimeout(timer);
    }
    if (started) {
      setStarted(false);
      onChanged?.();
    }
  }, [onChanged, result, started]);

  const running = overview?.gate.state === 'running' || started || mutation.busy;
  const gate = running ? 'running' : overview?.gate.state;
  const labels = gateLabels(t);
  if (evaluation && evaluation.scores.maximum !== 5) labels.passed = t('evaluation.skillStatic.rulesPassed');
  const gateMessage = gate === 'failed' ? overview?.gate.message : gate && gate !== 'not_started' ? labels[gate] : undefined;
  const repairAction = workbenchSessionId && overview?.gate.state === 'blocked' && overview.gate.highIssueCount > 0 && evaluation
    ? currentRepair ? <Link className="text-xs text-primary hover:underline" href={`/skill-opt/${encodeURIComponent(name)}/${version}?` +
      new URLSearchParams({ sessionId: currentRepair.optSessionId, workbenchSessionId })}>{t('skillWorkbench.workbenchStaticQuality.openRepairSession')}</Link>
      : <Button type="button" size="sm" variant={toolbar?.onOpenEvaluation ? 'outline' : 'default'}
        disabled={repair.busy || running || mutation.busy} onClick={() => void repair.run(evaluation.id, async (signal, key) => {
        const result = await workbench.repairStaticQuality(projectId, workbenchSessionId, evaluation.id, key, signal);
        if (signal.aborted) return;
        setRepairRun({ evaluationId: evaluation.id, optSessionId: result.optSessionId });
        onChanged?.();
      })}>
        {repair.busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <WandSparkles className="size-3.5" aria-hidden />}
        {repair.busy ? t('skillWorkbench.workbenchStaticQuality.startingRepair') : t('skillWorkbench.workbenchStaticQuality.fixHighRiskIssuesWithAi', { highIssueCount: overview.gate.highIssueCount })}
      </Button>
    : undefined;
  const publishAction = toolbar && <Button type="button" size="sm"
    disabled={toolbar.publishingDisabled || running || (!toolbar.allowPublishWithoutEvaluation && overview?.gate.state !== 'passed')}
    onClick={toolbar.publish}>{t('skillWorkbench.skillWorkbench.publishDraft')}</Button>;
  if (toolbar?.onOpenEvaluation) {
    const badge = gate ?? (result?.error !== undefined ? 'failed' : 'running');
    const count = overview?.gate.highIssueCount ?? 0;
    const label = badge === 'blocked' && count > 0 ? t('skillWorkbench.workbenchStaticQuality.blockingIssueCount', { count })
      : badge === 'stale' ? t('skillWorkbench.workbenchStaticQuality.snapshotFilesChanged')
        : !gate && badge === 'running' ? t('skillWorkbench.workbenchStaticQuality.readingQualityGate') : labels[badge];
    return <>
      <button type="button" title={gateMessage} onClick={toolbar.onOpenEvaluation}
        className={cn('inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium', gateTones[badge])}>
        <GateIcon state={badge} />{label}
      </button>
      {repairAction}
      {publishAction}
      {repair.error && <p role="alert" className="break-words text-xs text-error">{repair.error}</p>}
    </>;
  }

  if (!result && !overview) return <div role="status" className="flex min-h-0 flex-1 items-center justify-center text-xs text-foreground-muted">
    <Loader2 className="mr-2 size-4 animate-spin" aria-hidden />{t('skillWorkbench.workbenchStaticQuality.loadingStaticQualityResults')}
  </div>;

  const published = !sessionId;
  return <section data-static-quality="" className="@container space-y-4">
    <header className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-4">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary-subtle text-primary">
        <ShieldCheck className="size-[18px]" aria-hidden />
      </span>
      <div className="min-w-0">
        <h2 className="text-sm font-semibold">{t('skillWorkbench.workbenchStaticQuality.staticQualityEvaluation')}</h2>
        <p className="mt-0.5 text-xs text-foreground-muted">
          {t('skillWorkbench.workbenchStaticQuality.checkScope')} · <span data-static-quality-source={published ? 'published' : 'draft'}>
            {t(published ? 'skillWorkbench.workbenchStaticQuality.publishedAsset' : 'skillWorkbench.workbenchStaticQuality.unpublishedSnapshot')}
          </span>
        </p>
      </div>
      <span className="flex-1" />
      {gate && <span role="status" data-static-quality-gate={gate} className={cn('inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium', gateTones[gate])}>
        <GateIcon state={gate} />{labels[gate]}
      </span>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!overview || running || mutation.busy || repair.busy} onClick={() => void mutation.run(
          JSON.stringify([overview?.contentHash, Boolean(evaluation)]), async (signal, key) => {
            const response = await api.runStaticEvaluation(projectId, { name, version, sessionId }, Boolean(evaluation), key, signal);
            if (signal.aborted) return;
            setRunOverview(response.overview);
            setStarted(response.kind === 'running');
            setRevision(value => value + 1);
            onChanged?.();
          })}>
          {running ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
          {evaluation ? t('skillWorkbench.workbenchStaticQuality.reevaluate') : t('skillWorkbench.workbenchStaticQuality.startEvaluation')}
        </Button>
        {publishAction}
      </div>
      {repairAction && <div data-static-quality-repair="" className="flex w-full flex-wrap items-center gap-3 rounded-md border border-error-border bg-error-subtle px-3 py-2.5">
        <div className="min-w-0 grow">
          <p className="text-xs font-medium text-error">{t('skillWorkbench.workbenchStaticQuality.repairFindingsTitle')}</p>
          <p className="mt-0.5 text-[11px] leading-4 text-foreground-secondary">{t('skillWorkbench.workbenchStaticQuality.generateARepairCandidateUsingThisEvaluationAnd')}</p>
        </div>
        {repairAction}
      </div>}
    </header>
    {result?.error !== undefined && <>
      <InsightReadState state={result} loading={t('skillWorkbench.workbenchStaticQuality.loadingStaticQualityResults')} />
      <Button size="sm" variant="outline" onClick={() => setRevision(value => value + 1)}>
        {t('skillWorkbench.workbenchStaticQuality.refreshEvaluation')}
      </Button>
    </>}
    {(mutation.error || repair.error) && <p role="alert" className="break-words text-sm text-error">{mutation.error || repair.error}</p>}
    {running && <section className="rounded-lg border border-border bg-card p-4">
      <h4 className="mb-3 flex items-center gap-2 text-xs font-medium">
        <Loader2 className="size-4 animate-spin text-primary" aria-hidden />{t('skillWorkbench.workbenchStaticQuality.evaluatingSnapshot')}
      </h4>
      <ol className="grid gap-2 md:grid-cols-4">
        {checkingSteps.map((step, index) => <li key={step} data-static-quality-check="" className="rounded-md bg-background-secondary px-2 py-2 text-[10px] text-foreground-secondary">
          <span className="mr-1 text-primary">{index + 1}.</span>{t(step)}
        </li>)}
      </ol>
    </section>}
    {overview && !evaluation && <p className="rounded-lg border border-dashed border-border bg-card p-10 text-center text-xs text-foreground-muted">
      {gateMessage || t(published ? 'skillWorkbench.workbenchStaticQuality.evaluationNotRun' :
        'skillWorkbench.workbenchStaticQuality.draftEvaluationNotRun')}
    </p>}
    {evaluation && <StaticQualityReport evaluation={evaluation} passed={gate === 'passed'} />}
  </section>;
}

function GateIcon({ state }: { state: WorkbenchStaticEvaluation['gate']['state'] }) {
  if (state === 'running') return <Loader2 className="size-3.5 animate-spin" aria-hidden />;
  if (state === 'passed') return <CheckCircle2 className="size-3.5" aria-hidden />;
  return <AlertTriangle className="size-3.5" aria-hidden />;
}

function StaticQualityReport({ evaluation, passed }: { evaluation: NonNullable<WorkbenchStaticEvaluation['evaluation']>; passed: boolean }) {
  const { localeTag, t } = useI18n();
  const scores = Object.entries(evaluation.scores.scores ?? {});
  const maximum = evaluation.scores.maximum ?? 100;
  const resultTime = new Date(evaluation.ranAt).toLocaleString(localeTag);
  return <>
    {(evaluation.status === 'failed' || evaluation.errorMessage) && <p role="alert" className="break-words text-sm text-error">
      {localizedServiceError(evaluation.errorCode ?? '', evaluation.errorMessage || t('skillWorkbench.workbenchStaticQuality.evaluationFailed2'))}
      {' · '}{evaluation.errorCode || 'WORKBENCH_STATIC_EVALUATION_FAILED'}
      {evaluation.errorId && t('skillWorkbench.skillWorkbench.errorId', { errorId: evaluation.errorId })}
    </p>}
    {scores.length > 0 && <p className="text-xs text-foreground-secondary">
      {t(maximum === 5 ? 'evaluation.skillStatic.rulesAndModel' : 'evaluation.skillStatic.rulesOnly')}
    </p>}
    {scores.length > 0 ? <dl className="grid grid-cols-2 gap-3 @min-[520px]:grid-cols-3">
      {scores.map(([dimension, score]) => <div key={dimension} data-static-score-dimension={dimension} className="rounded-lg border border-border bg-card p-3">
        <dt className="break-words text-xs text-foreground-muted">{t('evaluation.skillStatic.' + dimension + 'Title')}</dt>
        <dd className="mt-1 text-xl font-semibold tabular-nums">
          {formatMetric(score, '', localeTag)}<span className="ml-1 text-xs font-normal text-foreground-muted">/ {maximum}</span>
        </dd>
        {evaluation.scores.comments?.[dimension] && <dd className="mt-1 break-words text-xs text-foreground-muted">{evaluation.scores.comments[dimension]}</dd>}
      </div>)}
    </dl> : <p className="rounded-lg border border-border bg-card p-4 text-xs text-foreground-muted">
      {t('skillWorkbench.workbenchStaticQuality.incompleteScores')}
    </p>}
    <section className="rounded-lg border border-border bg-card">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        {passed ? <CheckCircle2 className="size-4 text-success" aria-hidden /> : <AlertTriangle className="size-4 text-warning" aria-hidden />}
        <h4 className="grow text-xs font-semibold">{t('skillWorkbench.workbenchStaticQuality.findingsCount', { count: evaluation.issues.length.toLocaleString(localeTag) })}</h4>
        <span className="text-xs text-foreground-muted"><time dateTime={evaluation.ranAt}>{resultTime}</time>
          {evaluation.durationMs !== null && <> · {formatMetric(evaluation.durationMs, ' ms', localeTag)}</>}
        </span>
      </header>
      {evaluation.issues.length > 0 ? <ul className="divide-y divide-border" aria-label={t('skillWorkbench.workbenchStaticQuality.issuesFoundByStaticEvaluation')}>
        {evaluation.issues.map(issue => <li key={issue.id} data-static-quality-finding="" className="px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-foreground-muted">
            <span className="rounded bg-background-secondary px-1.5 py-0.5">{issue.severity}</span>
            <span>{issue.dimension}</span>
          </div>
          <p className="mt-1 break-words font-medium">{issue.summary}</p>
          {issue.suggestedFix && <p className="mt-1 whitespace-pre-wrap break-words leading-5 text-foreground-secondary">{issue.suggestedFix}</p>}
          {(issue.evidence || issue.reasoning) && <details className="mt-2 text-foreground-secondary">
            <summary className="cursor-pointer">{t('skillWorkbench.workbenchStaticQuality.findingEvidenceDetails')}</summary>
            {issue.evidence && <pre className="mt-2 whitespace-pre-wrap break-words">{issue.evidence}</pre>}
            {issue.reasoning && <p className="mt-2 whitespace-pre-wrap break-words">{issue.reasoning}</p>}
          </details>}
        </li>)}
      </ul> : <p className="px-4 py-6 text-center text-xs text-foreground-muted">{t('skillWorkbench.workbenchStaticQuality.noFindings')}</p>}
    </section>
  </>;
}

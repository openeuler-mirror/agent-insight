'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { SkillCandidateRecords } from '@/components/modules/optimization/SkillCandidateRecords';
import { useI18n } from '@/i18n/provider';
import type { DiagnosisRun, DiagnosisSkillBaseline } from '@/lib/api/modules/diagnosis/diagnosis';
import { createOptimizationClient, type TeamPlan } from '@/lib/api/modules/optimization/optimization';
import { baselineKey, teamSkillRows } from '@/lib/modules/diagnosis/team-optimization';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { TraceSkillsVerification } from './SkillsVerification';
import { TeamOptimizationPlan } from './TeamOptimizationPlan';

const api = createOptimizationClient();
const key = 'diagnosis.runParity.';
type DraftProps = { projectId: string; run: DiagnosisRun };
export const diagnosisOptimizationHistoryAnchor = 'diagnosis-optimization-history';
const skillVersionKey = (skill: DiagnosisSkillBaseline) => JSON.stringify([skill.name, skill.version]);

function recordedBaselines(run: DiagnosisRun) {
  const recorded = [
    ...(run.skills ?? []),
    ...teamSkillRows(run).flatMap(row => row.baseline ? [row.baseline] : []),
    ...(run.findings?.flatMap(finding => finding.skill ? [finding.skill] : []) ?? []),
  ];
  const versionsWithDigest = new Set(recorded.filter(skill => skill.digest).map(skillVersionKey));
  return [...new Map(recorded.filter(skill => skill.digest || !versionsWithDigest.has(skillVersionKey(skill)))
    .map(skill => [baselineKey(skill), skill] as const)).entries()];
}

function PlanReview({ projectId, run, plan }: DraftProps & { plan: TeamPlan }) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [candidate, setCandidate] = useState('');
  const [failure, setFailure] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const items = plan.selection.findings.map(index => run.findings?.[index]);
  const valid = items.length > 0 && items.every(item => item?.skill?.name === plan.name &&
    item.skill.version === plan.version && item.skill.digest === plan.skill.digest);
  async function propose() {
    if (!valid || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setFailure('');
    try {
      const result = await api.proposeCandidate(projectId, run.id, plan.skill, 'team-' + plan.id, plan.selection, controller.signal);
      if (!controller.signal.aborted) setCandidate(result.id);
    } catch (error) {
      if (!controller.signal.aborted) setFailure(errorMessage(error));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  return <div className="space-y-3 border-t border-border pt-3">
    {valid ? <>
      <ol className="list-decimal space-y-1 pl-5">{items.map((item, i) =>
        <li key={plan.selection.findings[i]} className="whitespace-pre-wrap break-words">{item?.explanation}</li>)}</ol>
      {plan.selection.constraints && <p className="whitespace-pre-wrap break-words">{t(key + 'constraints')} · {plan.selection.constraints}</p>}
      <p className="text-xs text-foreground-muted">{t('team.candidateScope')}</p>
      <Button size="sm" type="button" disabled={pending || !!candidate} onClick={() => void propose()}>
        {t(pending ? 'team.preparingCandidate' : candidate ? 'team.candidateReady' : 'team.createCandidate')}
      </Button>
      {failure && <p role="alert" className="break-words text-error">{failure}</p>}
    </> : <p role="alert">{t(key + 'baselineMismatch')}</p>}
    <SkillCandidateRecords projectId={projectId} diagnosisId={run.id} name={plan.name} version={plan.version}
      revision={candidate ? 1 : 0} />
  </div>;
}

function OptimizationHistory({ projectId, run, revision }: DraftProps & { revision: number }) {
  const { t, localeTag } = useI18n();
  const [retry, setRetry] = useState(0);
  const list = useInsightRead(useCallback(async (signal: AbortSignal) =>
    (await api.listTeamPlans(projectId, run.id, signal)).plans, [projectId, run.id, revision, retry]));
  const history = useRef<HTMLDetailsElement>(null);
  const [review, setReview] = useState('');
  const [batch, setBatch] = useState<string[]>([]);
  useEffect(() => {
    function locate() {
      const params = new URLSearchParams(window.location.hash.slice(1));
      const id = params.get('review');
      if (!history.current || !id || !list?.data?.some(plan => plan.id === id)) return;
      history.current.open = true;
      setBatch(params.getAll('plan'));
      setReview(id);
      history.current.scrollIntoView({ block: 'start' });
    }
    locate();
    window.addEventListener('hashchange', locate);
    return () => window.removeEventListener('hashchange', locate);
  }, [list?.data]);
  const plans = list?.data ?? [];
  const selected = plans.find(plan => plan.id === review);
  const ordered = batch.length ? [...plans].sort((a, b) => Number(batch.includes(b.id)) - Number(batch.includes(a.id))) : plans;
  return <details ref={history} id={diagnosisOptimizationHistoryAnchor} className="scroll-mt-4 border-t border-border px-5 py-4">
    <summary className="cursor-pointer font-medium">{t(key + 'optimizationHistoryCount', { count: plans.length })}</summary>
    <div className="mt-3 space-y-3">
      {!list && <p role="status">{t(key + 'loadingCopilotHistory')}</p>}
      {list && 'error' in list && <p role="alert">{errorMessage(list.error)}
        <Button type="button" variant="outline" onClick={() => setRetry(value => value + 1)}>{t(key + 'retryBaseline')}</Button>
      </p>}
      {list?.data && !plans.length && <p>{t(key + 'noCopilotHistory')}</p>}
      <div className="flex flex-wrap gap-2">{ordered.map(plan =>
        <Button key={plan.id} type="button" size="sm" variant={plan.id === review ? 'default' : 'outline'}
          onClick={() => setReview(plan.id)}>{plan.name} · v{plan.version} · {new Date(plan.updatedAt).toLocaleString(localeTag)}</Button>)}</div>
      {selected && <PlanReview key={selected.id} projectId={projectId} run={run} plan={selected} />}
    </div>
  </details>;
}

export function DiagnosisOptimizationDraft({ projectId, run }: DraftProps) {
  const executionId = run.capabilities?.skillVerification?.executionId;
  const verification = executionId && <TraceSkillsVerification key={executionId} projectId={projectId} executionId={executionId} readOnly />;
  if (run.state !== 'completed') return verification;
  return <TeamOptimizationPlan key={JSON.stringify([projectId, run.id])} projectId={projectId} run={run}
    skills={recordedBaselines(run)} history={revision => <>
      {verification}
      <OptimizationHistory projectId={projectId} run={run} revision={revision} />
    </>} />;
}

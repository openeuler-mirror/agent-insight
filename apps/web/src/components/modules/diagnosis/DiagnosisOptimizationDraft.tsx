'use client';

import Link from 'next/link';
import { FindingMultiSelect } from './FindingMultiSelect';
import { TraceSkillsVerification } from './SkillsVerification';
import { TeamOptimizationPlan } from './TeamOptimizationPlan';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, type ReactNode, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, FileText, LockKeyhole, WandSparkles } from 'lucide-react';
import { baselineKey, isTeamDiagnosis, teamSkillRows } from '@/lib/modules/diagnosis/team-optimization';
import { Button } from '@/components/shared/ui/button';
import { useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { useI18n } from '@/i18n/provider';
import type { DiagnosisRun, DiagnosisSkillBaseline } from '@/lib/api/modules/diagnosis/diagnosis';
import { createOptimizationClient, type SkillVersionFiles } from '@/lib/api/modules/optimization/optimization';
import { createSkillCandidateClient } from '@/lib/api/modules/optimization/skill-candidates';
import { createSkillWorkbenchClient } from '@/lib/api/modules/optimization/skill-workbench';
import { errorMessage } from '@/lib/shared/errors/api-request';

const api = createOptimizationClient();
const workbench = createSkillWorkbenchClient();
const workbenchHref = (id: string) => '/skill-workbench?' + new URLSearchParams({ sessionId: id });
const candidates = createSkillCandidateClient();
export const diagnosisOptimizationHistoryAnchor = 'diagnosis-optimization-history';
const skillVersionKey = (skill: DiagnosisSkillBaseline) => JSON.stringify([skill.name, skill.version]);

type BaselineCheck = { scope: string } & (
  | { status: 'verified'; snapshot: SkillVersionFiles }
  | { status: 'mismatch' | 'missing-files' }
  | { status: 'unavailable'; message: string }
);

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

function candidateHref(name: string, version: number, candidateId: string) {
  return '/skill-opt/' + encodeURIComponent(name) + '/' + version + '#' + encodeURIComponent(candidateId);
}

function SavedDiagnosisCandidates({ projectId, diagnosisId, name, version }: {
  projectId: string; diagnosisId: string; name: string; version: number;
}) {
  const { t, localeTag } = useI18n();
  const [retry, setRetry] = useState(0);
  const read = useCallback(async (signal: AbortSignal) => {
    const records = await candidates.list(projectId, name, version, { diagnosisId }, signal);
    return records.filter(record => record.sourceDiagnosisId === diagnosisId);
  }, [projectId, name, version, diagnosisId, retry]);
  const state = useInsightRead(read);
  const key = 'diagnosis.runParity.';
  if (!state) return <p role="status" className="text-xs text-foreground-muted">{t(key + 'loadingSavedDrafts')}</p>;
  if ('error' in state) return <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-error">
    <span>{t(key + 'failedToReadDrafts')} · {errorMessage(state.error)}</span>
    <Button type="button" size="sm" variant="outline" onClick={() => setRetry(value => value + 1)}>{t('diagnosis.fault-history.reload')}</Button>
  </div>;
  if (!state.data?.length) return null;

  return <div className="space-y-2 border-t border-border pt-3">
    <h4 className="text-xs font-medium">{t(key + 'savedDrafts')}</h4>
    <ul className="divide-y divide-border">
      {state.data.map(record => <li key={record.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2">
        <Link href={candidateHref(name, version, record.id)} prefetch={false} className="min-w-0 break-words text-primary hover:underline">
          {record.summary || record.candidateVersionLabel}
        </Link>
        {record.retest && record.status !== 'retesting' && <span className="text-xs text-foreground-muted">
          {t('optimization.skillCandidateRecords.retestSummary', {
            result: t(record.retest.passed ? 'optimization.skillCandidateRecords.passed' : 'optimization.skillCandidateRecords.failed'),
            before: record.retest.sourceScore.toLocaleString(localeTag, { maximumFractionDigits: 2 }),
            after: record.retest.candidateScore.toLocaleString(localeTag, { maximumFractionDigits: 2 }),
          })}
        </span>}
      </li>)}
    </ul>
  </div>;
}

type DraftProps = { projectId: string; run: DiagnosisRun };

function OptimizationHistory({ projectId, run, revision, children }: DraftProps & { revision?: number; children?: ReactNode }) {
  const { t, localeTag } = useI18n();
  const key = 'diagnosis.runParity.';
  const [historyRetry, setHistoryRetry] = useState(0);
  const savedPlans = useInsightRead(useCallback((signal: AbortSignal) =>
    workbench.listSessions(projectId, signal, run.id), [projectId, run.id, historyRetry, revision]));
  const content = <>
    {!savedPlans && <p role="status" className="text-xs text-foreground-muted">{t(key + 'loadingCopilotHistory')}</p>}
    {savedPlans?.error !== undefined && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-error">
      <span>{t(key + 'failedToReadCopilotHistory')} · {errorMessage(savedPlans.error)}</span>
      <Button size="sm" variant="outline" onClick={() => setHistoryRetry(value => value + 1)}>
        {t('diagnosis.fault-history.reload')}
      </Button>
    </div>}
    {savedPlans?.data && (savedPlans.data.length ? <ul className="divide-y divide-border">
      {savedPlans.data.map(plan => <li key={plan.id}>
        <Link href={workbenchHref(plan.id)} prefetch={false}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded py-2 text-primary hover:underline">
          <span className="min-w-0 break-words font-medium">{plan.title}</span>
          {Number.isFinite(Date.parse(plan.updatedAt)) && <time dateTime={plan.updatedAt} className="text-xs text-foreground-muted">
            {new Date(plan.updatedAt).toLocaleString(localeTag, { dateStyle: 'medium', timeStyle: 'short' })}
          </time>}
          <span className="text-xs">{t(key + 'openCopilotPlan')}</span>
        </Link>
      </li>)}
    </ul> : <p className="text-xs text-foreground-muted">{t(key + 'noCopilotHistory')}</p>)}
  </>;
  if (revision === undefined) return <section id={diagnosisOptimizationHistoryAnchor} className="scroll-mt-4 space-y-3 border-b border-border px-5 py-4">
    <h3 className="font-medium">{t(key + 'optimizationHistory')}</h3>
    {content}
    {children}
  </section>;
  return <details id={diagnosisOptimizationHistoryAnchor} className="scroll-mt-4 border-t border-border px-5 py-4">
    <summary className="cursor-pointer font-medium">{savedPlans?.data
      ? t(key + 'optimizationHistoryCount', { count: savedPlans.data.length }) : t(key + 'optimizationHistory')}</summary>
    <div className="mt-3 space-y-3">{content}</div>
  </details>;
}

export function DiagnosisOptimizationDraft({ projectId, run }: DraftProps) {
  const cluster = isTeamDiagnosis(run);
  const executionId = run.capabilities?.skillVerification?.executionId;
  const verification = executionId && (run.protocol || cluster)
    ? <TraceSkillsVerification key={executionId} projectId={projectId} executionId={executionId} readOnly={cluster} />
    : null;
  if (run.state !== 'completed') return verification;
  if (!cluster) return <>
    {verification}
    <SingleOptimizationDraft projectId={projectId} run={run} />
  </>;
  const skills = recordedBaselines(run);
  return <TeamOptimizationPlan key={JSON.stringify([projectId, run.id])} projectId={projectId} run={run} skills={skills}
    history={revision => <>
      {verification}
      <OptimizationHistory projectId={projectId} run={run} revision={revision} />
    </>} />;
}

function SingleOptimizationDraft({ projectId, run }: DraftProps) {
  const { t } = useI18n();
  const router = useRouter();
  const findings = (run.findings ?? []).map((finding, index) => ({ ...finding, index }));
  const skills = recordedBaselines(run);
  const [chosen, setChosen] = useState('');
  const [baselineCheck, setBaselineCheck] = useState<BaselineCheck>();
  const [selectedFindings, setSelected] = useState<number[]>([]);
  const [constraints, setConstraints] = useState('');
  const [failure, setFailure] = useState('');
  const [retry, setRetry] = useState(0);
  const [workbenchId, setWorkbenchId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const chosenKey = skills.length === 1 ? skills[0][0] : chosen;
  const baseline = skills.find(([key]) => key === chosenKey)?.[1];
  const baselineName = baseline?.name;
  const baselineVersion = baseline?.version;
  const baselineDigest = baseline?.digest;
  const scope = JSON.stringify([projectId, chosenKey]);
  const check = baselineCheck?.scope === scope ? baselineCheck : undefined;
  const version = check?.status === 'verified' ? check.snapshot : undefined;
  const authorized = new Set(run.capabilities?.skillOptimization.eligibleFindings ?? []);
  const eligible = new Set(findings.filter(({ skill, index }) => authorized.has(index) && skill?.digest && baselineKey(skill) === chosenKey).map(finding => finding.index));
  const selected = selectedFindings.filter(index => eligible.has(index));
  const key = 'diagnosis.runParity.';
  const capabilityReason = run.capabilities?.skillOptimization.reason;
  const missingVersion = t(key + 'noRecordedSkill');
  const reason = capabilityReason === 'skill-unrecorded' ? missingVersion
    : capabilityReason === 'findings-unlinked' ? t(key + 'noFindingsForBaseline')
    : !baselineDigest ? t(key + 'baselineDigestMissing')
    : check?.status === 'mismatch' ? t(key + 'baselineMismatch')
    : check?.status === 'missing-files' ? t(key + 'baselineContentsUnavailable')
    : check?.status === 'unavailable' ? check.message
    : !version ? t(key + 'verifyingSnapshot')
    : !eligible.size ? t(key + 'noFindingsForBaseline') : !selected.length ? t(key + 'selectFindings') : '';
  useEffect(() => () => operation.current?.abort(), []);

  useEffect(() => {
    if (!baselineName || baselineVersion === undefined || !baselineDigest) return;
    const controller = new AbortController();
    api.getVersion(projectId, baselineName, baselineVersion, controller.signal, true).then(result => {
      if (controller.signal.aborted) return;
      if (result.name !== baselineName || result.version !== baselineVersion || result.skill?.digest !== baselineDigest ||
        result.skill.revision !== String(baselineVersion)) {
        setBaselineCheck({ scope, status: 'mismatch' });
      } else if (!result.fileContents || typeof result.fileContents['SKILL.md'] !== 'string' ||
        !Object.values(result.fileContents).every(text => typeof text === 'string')) {
        setBaselineCheck({ scope, status: 'missing-files' });
      } else setBaselineCheck({ scope, status: 'verified', snapshot: result });
    }, error => {
      if (!controller.signal.aborted) setBaselineCheck({ scope, status: 'unavailable', message: errorMessage(error) });
    });
    return () => controller.abort();
  }, [projectId, baselineName, baselineVersion, baselineDigest, scope, retry]);

  function selectBaseline(value: string) {
    setChosen(value);
    setBaselineCheck(undefined);
    setSelected([]);
    setConstraints('');
    setWorkbenchId(undefined);
    setFailure('');
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!version || reason || operation.current || workbenchId) return;
    const selection = { findings: [...selected].sort((left, right) => left - right), constraints: constraints.trim() || undefined };
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setFailure('');
    try {
      const session = await workbench.importDiagnosisPlan(projectId, run.id, version.skill, selection, controller.signal);
      if (!controller.signal.aborted) {
        setWorkbenchId(session.id);
        router.push(workbenchHref(session.id));
      }
    } catch (error) {
      if (!controller.signal.aborted) setFailure(errorMessage(error));
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section className="shrink-0 overflow-hidden rounded-lg border border-border bg-card text-sm">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
      <div>
        <h2 className="flex items-center gap-2 font-medium">
          <WandSparkles className="size-4 text-foreground-secondary" aria-hidden />{t(key + 'optimizationDraft')}
        </h2>
        <p className="mt-1 text-xs text-foreground-muted">{t(key + 'draftInstructions')}</p>
      </div>
      {version && <span className="inline-flex items-center gap-1.5 rounded-md bg-success-subtle px-2 py-1 text-xs text-success">
        <CheckCircle2 className="size-3.5" aria-hidden />{t(key + 'baselineReady')}
      </span>}
    </header>
    <OptimizationHistory projectId={projectId} run={run}>
      {baseline && <SavedDiagnosisCandidates projectId={projectId} diagnosisId={run.id}
        name={baseline.name} version={baseline.version} />}
      {!baseline && skills.length > 1 && <p className="text-xs text-foreground-muted">{t(key + 'chooseSkillForCandidateHistory')}</p>}
    </OptimizationHistory>
    <form className="space-y-4 bg-background-secondary p-5" onSubmit={submit}>
      {skills.length ? <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <p className="mb-2 text-xs text-foreground-secondary">{t(key + 'targetSkill')}</p>
          {skills.length === 1 ? <p className="break-all rounded-md border border-border bg-background px-3 py-2.5">{baselineName}</p> :
            <div className="relative">
              <select aria-label={t(key + 'targetSkill')} value={chosen} disabled={busy} onChange={event => selectBaseline(event.target.value)}
                className="h-10 w-full appearance-none truncate rounded-md border border-border bg-card py-2 pl-3 pr-9 text-sm">
                <option value="">{t(key + 'chooseTargetSkill')}</option>
                {skills.map(([id, skill]) => {
                  const sameName = skills.filter(([, other]) => other.name === skill.name);
                  const sameVersion = sameName.filter(([, other]) => other.version === skill.version);
                  const label = sameName.length > 1 ? skill.name + ' · v' + skill.version : skill.name;
                  return <option value={id} key={id}>{label}{sameVersion.length > 1 && ' · ' + skill.digest?.slice(7, 15)}</option>;
                })}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-3 size-4 text-foreground-muted" aria-hidden />
            </div>}
        </div>
        <div>
          <p className="mb-2 text-xs text-foreground-secondary">{t(key + 'executionVersion')}</p>
          <div className="flex min-h-10 flex-wrap items-center gap-2 rounded-md border border-border bg-background-secondary px-3 py-2.5">
            <LockKeyhole className="size-4 text-foreground-muted" aria-hidden />
            <span>{baselineVersion === undefined ? '—' : 'v' + baselineVersion}</span>
            {baseline && <span className="text-xs text-foreground-muted">{t(key + 'fixedAtExecution')}</span>}
          </div>
        </div>
      </div> : <p className="rounded-md border border-border bg-card p-4 text-foreground-secondary">{missingVersion}</p>}
      <FindingMultiSelect key={chosenKey} findings={findings} eligible={eligible} selected={selected} disabled={busy || !!workbenchId}
        emptyReason={run.debugReport?.skippedReason} onChange={setSelected} />
      {!!skills.length && !baseline && <p className="p-5 text-xs text-foreground-muted">{t(key + 'selectSkillToInspect')}</p>}
      {baseline && <>
        {!baselineDigest && <p role="status" className="rounded-md bg-warning-subtle p-3 text-xs text-warning">{reason}</p>}
        {baselineDigest && !check && <p role="status" className="text-xs text-foreground-muted">{reason}</p>}
        {check?.status === 'mismatch' && <p role="alert" className="rounded-md bg-warning-subtle p-3 text-xs text-error">{reason}</p>}
        {(check?.status === 'unavailable' || check?.status === 'missing-files') && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-error">
          <span className="break-words">{reason}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => { setBaselineCheck(undefined); setRetry(value => value + 1); }}>
            {t(key + 'retryBaseline')}
          </Button>
        </div>}
        {version?.fileContents && <details className="rounded-md border border-border bg-background">
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium">
            {t(key + 'confirmedBaseline')}{' · v' + baselineVersion}
          </summary>
          <div className="space-y-2 border-t border-border p-3">
            {Object.entries(version.fileContents).map(([file, content]) => <details key={file}>
              <summary className="cursor-pointer break-all text-xs"><FileText className="mr-1 inline size-3.5" aria-hidden />{file}</summary>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background-secondary p-3 text-xs">{content}</pre>
            </details>)}
          </div>
        </details>}
        <label className="block">
          <span className="flex justify-between gap-2 text-xs font-medium">
            {t(key + 'constraints')}<span className="font-normal text-foreground-muted">{t(key + 'constraintsOptional')}</span>
          </span>
          <textarea className="mt-2 min-h-24 w-full rounded-md border border-border bg-background p-3 text-sm" rows={3} value={constraints}
            placeholder={t(key + 'constraintsExample')} maxLength={8000} disabled={busy || !!workbenchId} onChange={event => setConstraints(event.target.value)} />
        </label>
        {failure && <p role="alert" className="break-words text-xs text-error">{failure}</p>}
        <footer className="-mx-5 -mb-5 mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-card px-5 py-4">
          <div className="min-w-0 flex-1">
            <p className="text-xs">{t(key + 'findingsCount', { count: selected.length })}{' · '}{t(key + 'executionVersion')}{' v' + baselineVersion}</p>
            {version && !reason && <p className="mt-1 text-xs text-foreground-muted">{t(key + 'reviewPlanInCopilot')}</p>}
            {version && reason && <p className="mt-1 text-xs text-foreground-muted" aria-live="polite">{reason}</p>}
          </div>
          {workbenchId ? <Button size="sm" asChild>
            <Link href={workbenchHref(workbenchId)}>
              {t(key + 'openCopilotPlan')}<ArrowRight className="size-4" aria-hidden />
            </Link>
          </Button> : <Button size="sm" type="submit" disabled={busy || !!reason}>
            {busy ? t('platform.accountProvisioning.submitting') : t(key + 'optimizationDraft')}<ArrowRight className="size-4" aria-hidden />
          </Button>}
        </footer>
      </>}
    </form>
  </section>;
}

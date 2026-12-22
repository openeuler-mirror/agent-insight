'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, FileText, LockKeyhole, WandSparkles } from 'lucide-react';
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
const baselineKey = (skill: DiagnosisSkillBaseline) => JSON.stringify([skill.name, skill.version, skill.digest]);
const findingLimit = 30;
type Finding = NonNullable<DiagnosisRun['findings']>[number] & { index: number };
type BaselineCheck = { scope: string } & (
  | { status: 'verified'; snapshot: SkillVersionFiles }
  | { status: 'mismatch' | 'missing-files' }
  | { status: 'unavailable'; message: string }
);

function recordedBaselines(run: DiagnosisRun) {
  const recorded = [
    ...(run.skills ?? []),
    ...(run.findings?.flatMap(finding => finding.skill ? [finding.skill] : []) ?? []),
  ];
  const versionsWithDigest = new Set(recorded.filter(skill => skill.digest).map(skillVersionKey));
  return [...new Map(recorded.filter(skill => skill.digest || !versionsWithDigest.has(skillVersionKey(skill)))
    .map(skill => [baselineKey(skill), skill] as const)).entries()];
}

function FindingMultiSelect({ findings, eligible, selected, disabled, onChange, emptyReason }: {
  findings: Finding[];
  eligible: ReadonlySet<number>;
  selected: number[];
  emptyReason?: string;
  disabled: boolean;
  onChange(values: number[]): void;
}) {
  const { t, localeTag } = useI18n();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const button = trigger.current;
    const popup = panel.current;
    if (!open || !button || !popup) return;
    function position(anchor: HTMLButtonElement, content: HTMLDivElement) {
      const { clientWidth, clientHeight } = document.documentElement;
      const { left, top, bottom, width } = anchor.getBoundingClientRect();
      const edge = 8;
      const gap = 6;
      const below = Math.max(0, clientHeight - bottom - gap - edge);
      const above = Math.max(0, top - gap - edge);
      const opensAbove = content.scrollHeight > below && above > below;
      const panelWidth = Math.min(width, clientWidth - edge * 2);
      Object.assign(content.style, {
        width: panelWidth + 'px',
        left: Math.max(edge, Math.min(left, clientWidth - panelWidth - edge)) + 'px',
        top: opensAbove ? 'auto' : Math.max(edge, bottom + gap) + 'px',
        bottom: opensAbove ? Math.max(edge, clientHeight - top + gap) + 'px' : 'auto',
        maxHeight: (opensAbove ? above : below) + 'px',
      });
    }
    const reposition = () => position(button, popup);
    reposition();
    popup.focus({ preventScroll: true });
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open]);

  const bulk = [...eligible].slice(0, findingLimit);
  const clear = selected.length > 0 && selected.length === bulk.length;
  const preview = findings.filter(finding => selected.includes(finding.index)).map(finding => finding.explanation)
    .join(localeTag.startsWith('zh') ? '；' : '; ');
  const key = 'diagnosis.runParity.';

  return <div>
    <div className="mb-2 flex items-center justify-between gap-3">
      <p id={id + '-label'} className="text-xs font-medium">{t(key + 'diagnosticFindings')}</p>
      <span className="text-xs text-foreground-muted">{t(key + 'usedInOptimization')}</span>
    </div>
    <button type="button" ref={trigger} popoverTarget={id} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={id} disabled={disabled || !findings.length} onClick={event => event.currentTarget.focus({ preventScroll: true })}
      className="flex min-h-14 w-full items-center gap-3 rounded-md border border-border bg-card px-3 py-2 text-left outline-none transition-colors hover:border-primary focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60">
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium">{selected.length
          ? t(key + 'selectedFindings', { count: selected.length }) : t(key + 'selectFindings')}</span>
        <span className="mt-1 block truncate text-xs text-foreground-muted">{preview || (findings.length
          ? t(key + 'availableFindings', { count: eligible.size }) : emptyReason || t(key + 'noOptimizationFindings'))}</span>
      </span>
      <span className="rounded-full bg-primary-subtle px-2 py-0.5 text-xs font-medium text-primary">{selected.length}</span>
      <ChevronDown className="size-4 shrink-0 text-foreground-muted" aria-hidden />
    </button>
    <div ref={panel} id={id} popover="auto" role="dialog" aria-labelledby={id + '-label'} tabIndex={-1}
      onToggle={event => setOpen(event.newState === 'open')}
      className="fixed inset-auto m-0 overflow-y-auto overscroll-contain rounded-md border border-card-border bg-card text-card-foreground shadow-sm outline-none">
      <div className="flex items-center justify-between gap-3 border-b border-border bg-background-secondary px-3 py-2">
        <span className="text-xs text-foreground-secondary">{t(key + 'chooseFindings')}</span>
        <button type="button" disabled={disabled || !bulk.length} onClick={() => onChange(clear ? [] : bulk)}
          className="shrink-0 text-xs font-medium text-primary disabled:opacity-50">
          {clear ? t(key + 'clearFindings') : eligible.size > findingLimit
            ? t(key + 'selectFirstFindings', { count: findingLimit }) : t(key + 'selectAllFindings')}
        </button>
      </div>
      <fieldset disabled={disabled} className="max-h-80 overflow-y-auto overscroll-contain">
        {findings.map(finding => {
          const checked = selected.includes(finding.index);
          const reason = !finding.skill?.digest ? t(key + 'findingHasNoBaseline')
            : !eligible.has(finding.index) ? t(key + 'findingRequiresBaseline') : undefined;
          return <label key={finding.index} className="flex items-start gap-2.5 border-b border-border px-3 py-3 last:border-b-0 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 hover:bg-background-secondary">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary" checked={checked}
              disabled={!!reason || (!checked && selected.length >= findingLimit)}
              onChange={event => onChange(event.target.checked ? [...selected, finding.index] : selected.filter(index => index !== finding.index))} />
            <span className="min-w-0 flex-1">
              <strong className="block break-words text-xs font-medium leading-5 text-foreground">{finding.explanation}</strong>
              {reason && <small className="block text-[11px] text-foreground-muted">{reason}</small>}
            </span>
          </label>;
        })}
      </fieldset>
      <div className="flex items-center justify-between border-t border-border bg-background-secondary px-3 py-2 text-xs text-foreground-muted">
        <span>{t(key + 'findingCount', { count: selected.length, total: findings.length })}</span>
        <span>{t(key + 'multipleFindings')}</span>
      </div>
    </div>
  </div>;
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

export function DiagnosisOptimizationDraft({ projectId, run }: { projectId: string; run: DiagnosisRun }) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const findings = (run.findings ?? []).map((finding, index) => ({ ...finding, index }));
  const skills = recordedBaselines(run);
  const [chosen, setChosen] = useState('');
  const [baselineCheck, setBaselineCheck] = useState<BaselineCheck>();
  const [selectedFindings, setSelected] = useState<number[]>([]);
  const [constraints, setConstraints] = useState('');
  const [failure, setFailure] = useState('');
  const [retry, setRetry] = useState(0);
  const [historyRetry, setHistoryRetry] = useState(0);
  const [workbenchId, setWorkbenchId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const chosenKey = skills.length === 1 ? skills[0][0] : chosen;
  const baseline = skills.find(([key]) => key === chosenKey)?.[1];
  const baselineName = baseline?.name;
  const baselineVersion = baseline?.version;
  const baselineDigest = baseline?.digest;
  const savedPlans = useInsightRead(useCallback((signal: AbortSignal) =>
    workbench.listSessions(projectId, signal, run.id), [projectId, run.id, historyRetry]));
  const scope = JSON.stringify([projectId, chosenKey]);
  const check = baselineCheck?.scope === scope ? baselineCheck : undefined;
  const version = check?.status === 'verified' ? check.snapshot : undefined;
  const authorized = new Set(run.capabilities?.skillOptimization.eligibleFindings ?? []);
  const eligible = new Set(findings.filter(({ skill, index }) => authorized.has(index) && skill?.digest && baselineKey(skill) === chosenKey).map(finding => finding.index));
  const selected = selectedFindings.filter(index => eligible.has(index));
  const key = 'diagnosis.runParity.';
  const capabilityReason = run.capabilities?.skillOptimization.reason;
  const reason = capabilityReason === 'skill-unrecorded' ? t(key + 'noRecordedSkill')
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
    <section id={diagnosisOptimizationHistoryAnchor} className="scroll-mt-4 space-y-3 border-b border-border px-5 py-4">
      <h3 className="font-medium">{t(key + 'optimizationHistory')}</h3>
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
      {baseline && <SavedDiagnosisCandidates projectId={projectId} diagnosisId={run.id}
        name={baseline.name} version={baseline.version} />}
      {!baseline && skills.length > 1 && <p className="text-xs text-foreground-muted">{t(key + 'chooseSkillForCandidateHistory')}</p>}
    </section>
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
      </div> : <p className="rounded-md border border-border bg-card p-4 text-foreground-secondary">{t(key + 'noRecordedSkill')}</p>}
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

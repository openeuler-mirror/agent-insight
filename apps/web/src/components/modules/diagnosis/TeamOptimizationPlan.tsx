'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, LockKeyhole, Plus, FilePenLine, Sparkles, WandSparkles } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/shared/ui/dialog';
import { useI18n } from '@/i18n/provider';
import type { DiagnosisRun, DiagnosisSkillBaseline } from '@/lib/api/modules/diagnosis/diagnosis';
import { createOptimizationClient, type SkillVersionFiles } from '@/lib/api/modules/optimization/optimization';
import { createSkillWorkbenchClient } from '@/lib/api/modules/optimization/skill-workbench';
import { baselineKey, groupTeamSkills, matchesTeamVersion, teamPlanHref, teamPlanRow, teamSkillRows, updateTeamDraft, type TeamDraft } from '@/lib/modules/diagnosis/team-optimization';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { FindingMultiSelect } from './FindingMultiSelect';

const api = createOptimizationClient();
const workbench = createSkillWorkbenchClient();
const key = 'diagnosis.runParity.';
type Row = ReturnType<typeof teamPlanRow>;
type GeneratedPlan = { sessionId: string; skill: DiagnosisSkillBaseline; findingCount: number };
type Inspection = { id: string; mode: 'snapshot' | 'evidence' | 'constraints' };
const columns = 'grid-cols-1 gap-3 md:grid-cols-[minmax(0,1.1fr)_minmax(0,0.65fr)_minmax(0,1.7fr)_minmax(0,0.6fr)]';
const action = 'inline-flex items-center gap-1 text-xs text-primary hover:underline disabled:opacity-50';

function SkillInspector({ row, mode, close, save }: {
  row: Row; mode: Inspection['mode']; close(): void; save(value: string): void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(row.selection.constraints ?? '');
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-w-xl grid-cols-1">
      <DialogTitle>{t(mode === 'constraints' ? key + 'constraints' : mode === 'snapshot' ? 'team.snapshot' : 'team.inspectSkill')}</DialogTitle>
      <DialogDescription className="break-all">{row.skill.name} · v{row.skill.version}
        <span className="block text-xs">{row.skill.digest}</span></DialogDescription>
      {mode === 'constraints' && <>
        <textarea className="w-full rounded-md border border-border bg-background p-3 text-sm" rows={6}
          aria-label={t(key + 'constraints')} placeholder={t(key + 'constraintsExample')} maxLength={8000}
          value={text} onChange={event => setText(event.currentTarget.value)} />
        <DialogFooter>
          <Button variant="outline" onClick={close}>{t('common.cancel')}</Button>
          <Button onClick={() => save(text.trim())}>{t('common.save')}</Button>
        </DialogFooter>
      </>}
      {mode === 'snapshot' && typeof row.snapshot === 'object' && Object.entries(row.snapshot.fileContents ?? {}).map(([file, body]) =>
        <details key={file} open={file === 'SKILL.md'} className="min-w-0">
          <summary className="cursor-pointer break-all text-sm">{file}</summary>
          <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background-secondary p-3 text-xs">{body}</pre>
        </details>)}
      {mode === 'evidence' && <>
        {row.sources.map(s => <div className="min-w-0 space-y-2" key={s.traceId + s.spanId}>
          <p className="font-medium">{s.agent} · {t(s.leader ? 'team.leaderSkill' : 'team.memberSkill')}</p>
          <Link className="break-all text-xs text-primary" href={'/trace/' + encodeURIComponent(s.traceId) + '?spanId=' + encodeURIComponent(s.spanId)}>
            {t('team.open')} · {s.spanId} ↗</Link>
          {s.checks.map((c, i) => <div key={i} className="rounded-md bg-background-secondary p-3 text-xs">
            <Link className="break-words text-primary" href={'/trace/' + encodeURIComponent(s.traceId) + '?spanId=' + encodeURIComponent(c.spanId)}>
              {c.label} · {c.spanId} ↗</Link><p className="mt-1 break-all">{c.detail}</p>
          </div>)}
        </div>)}
        {row.items.map(item => <p key={item.index} className="whitespace-pre-wrap break-words text-sm">{item.explanation}</p>)}
        {typeof row.snapshot === 'string' && <p role="alert">{row.snapshot}</p>}
        {!row.sources.length && !row.items.length && <p>{t('team.noLinkedIssues')}</p>}
      </>}
    </DialogContent>
  </Dialog>;
}

function SkillRow({ row, busy, edit, inspect, reload }: {
  row: Row; busy: boolean; edit(patch: Partial<TeamDraft>): void; inspect(mode: Inspection['mode']): void; reload(): void;
}) {
  const { t } = useI18n();
  const checks = row.sources.flatMap(s => s.checks);
  const unavailable = !row.skill.digest || typeof row.snapshot === 'string';
  const reason = unavailable ? 'team.versionUnavailable'
    : !row.items.length ? checks.length && checks.every(c => c.status === 'passed') ? 'team.noIssue' : 'team.unassigned'
    : !row.verified ? key + 'verifyingSnapshot' : '';
  const label = row.skill.name + ' · v' + row.skill.version;
  return <div className={columns + ' grid items-center border-t border-border px-5 py-4 ' +
    (row.checked ? 'bg-primary-subtle/50 shadow-[inset_3px_0_0_var(--primary)]' : '')}>
    <label className="flex min-w-0 items-center gap-3">
      <input type="checkbox" className="size-4 shrink-0 accent-primary" aria-label={label} checked={row.checked}
        disabled={busy || !row.ready} onChange={e => edit({ checked: e.currentTarget.checked })} />
      <span className="min-w-0 break-all font-medium">{row.skill.name}
        {row.sources.map(s => <span className="mt-1 block text-xs font-normal text-foreground-muted" key={s.traceId + s.spanId}>
          <span className="mr-1.5 inline-block rounded bg-background-secondary px-1.5 py-0.5">{t(s.leader ? 'team.leaderSkill' : 'team.memberSkill')}</span>{s.agent}
        </span>)}
      </span>
    </label>
    <div className="flex flex-wrap items-center gap-2 text-xs md:flex-col md:items-start">
      <span className="inline-flex flex-wrap items-center gap-1"><LockKeyhole className="size-3.5" aria-hidden />v{row.skill.version}
        <span className="text-foreground-muted">{t(key + 'fixedAtExecution')}</span></span>
      {row.verified && <button type="button" className={action} onClick={() => inspect('snapshot')}>
        {t('team.snapshot')}<ChevronRight className="size-3.5" aria-hidden /></button>}
    </div>
    <div className="min-w-0">
      {reason ? <div className="space-y-1 text-xs text-foreground-muted">
        <p>{t(reason)}</p>
        {typeof row.snapshot === 'string' && <button className={action} disabled={busy} type="button" onClick={reload}>{t(key + 'retryBaseline')}</button>}
      </div> : <FindingMultiSelect skillLabel={label} findings={row.items} eligible={new Set(row.items.map(f => f.index))}
        selected={row.selection.findings} disabled={busy} onChange={findings => edit({ findings })} />}
    </div>
    <div className="flex flex-wrap items-center gap-3 md:flex-col md:items-end">
      {!reason && <button type="button" className={action} disabled={busy} onClick={() => inspect('constraints')}>
        {row.selection.constraints ? <FilePenLine className="size-3.5" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
        {t(row.selection.constraints ? 'team.editConstraint' : 'team.addConstraint')}</button>}
      <button type="button" className={action} onClick={() => inspect('evidence')}>{t('team.evidence')}</button>
    </div>
  </div>;
}

function GeneratedPlans({ plans, adjust }: { plans: GeneratedPlan[]; adjust(): void }) {
  const { t } = useI18n();
  const ids = plans.map(plan => plan.sessionId);
  return <>
    <div className="border-t border-border px-5 py-4">
      <p role="status" className="flex items-center gap-2 font-medium text-success">
        <CheckCircle2 className="size-4" aria-hidden />{t('team.generated', { count: plans.length })}
      </p>
      <ul className="mt-2 divide-y divide-border">
        {plans.map(({ sessionId, skill, findingCount }) => <li key={sessionId} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div className="space-y-1">
            <b className="break-all">{skill.name} · v{skill.version}</b>
            <p className="text-xs text-foreground-muted">{t(key + 'findingsCount', { count: findingCount })}</p>
          </div>
          <Link className={action} href={teamPlanHref(sessionId, ids)}>{t('team.reviewPlan')} ↗</Link>
        </li>)}
      </ul>
    </div>
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4">
      <Button type="button" variant="outline" onClick={adjust}><ChevronLeft aria-hidden />{t('team.adjust')}</Button>
      <Button asChild><Link href={teamPlanHref(ids[0], ids)}>{t('team.openCopilot')}<ArrowRight aria-hidden /></Link></Button>
    </footer>
  </>;
}

export function TeamOptimizationPlan({ projectId, run, skills, history }: {
  projectId: string; run: DiagnosisRun; skills: [string, DiagnosisSkillBaseline][]; history(revision: number): ReactNode;
}) {
  const { t } = useI18n();
  const planId = useId();
  const [expanded, setExpanded] = useState(true);
  const [generated, setGenerated] = useState<GeneratedPlan[]>();
  const [drafts, setDrafts] = useState(new Map<string, TeamDraft>());
  const [inspection, setInspection] = useState<Inspection>();
  const [confirming, setConfirming] = useState(false);
  const [checks, setChecks] = useState(new Map<string, SkillVersionFiles | string>());
  const [retry, setRetry] = useState(0);
  const [prepared, setPrepared] = useState(new Map<string, string>());
  const [errors, setErrors] = useState(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const operation = useRef<AbortController | null>(null);
  const checkList = JSON.stringify(skills.filter(([, s]) => s.digest).map(([, s]) => s));
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    const requests: DiagnosisSkillBaseline[] = JSON.parse(checkList);
    setChecks(new Map());
    const checkNext = async () => {
      while (requests.length && !controller.signal.aborted) {
        const skill = requests.shift()!;
        let value: SkillVersionFiles | string;
        try {
          const result = await api.getVersion(projectId, skill.name, skill.version, controller.signal, true);
          value = matchesTeamVersion(skill, result) ? result : t('team.versionUnavailable');
        } catch (error) {
          value = errorMessage(error);
        }
        if (!controller.signal.aborted) setChecks(previous => new Map(previous).set(baselineKey(skill), value));
      }
    };
    void Promise.all([checkNext(), checkNext(), checkNext()]);
    return () => controller.abort();
  }, [checkList, projectId, retry, t]);

  const rows = groupTeamSkills(run, skills).map(g => teamPlanRow(g, drafts.get(g.id), checks.get(g.id)));
  const unresolved = teamSkillRows(run).filter(s => !s.baseline);
  const actionable = rows.some(row => row.items.length);
  const ready = rows.filter(row => row.ready);
  const targets = ready.filter(row => row.checked);
  const successes = targets.filter(row => prepared.has(row.key));
  const selectedCount = targets.reduce((count, row) => count + row.selected.length, 0);
  const conflict = new Set(targets.map(row => row.skill.name)).size !== targets.length;
  const inspected = rows.find(row => row.id === inspection?.id);
  const canSubmit = !busy && !!targets.length && !conflict;
  function edit(ids: string[], patch: Partial<TeamDraft>) {
    setDrafts(previous => updateTeamDraft(previous, ids, patch));
    setFailure('');
  }

  async function generate(only?: Row) {
    if (!canSubmit || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setFailure('');
    setConfirming(false);
    const sessions = new Map(prepared);
    try {
      // No session should be created until every requested baseline has passed preflight.
      const verified = [];
      for (const row of only ? [only] : targets) {
        const snapshot = await api.getVersion(projectId, row.skill.name, row.skill.version, controller.signal, true);
        if (controller.signal.aborted) return;
        if (!matchesTeamVersion(row.skill, snapshot)) {
          setChecks(previous => new Map(previous).set(row.id, t('team.versionUnavailable')));
          edit([row.id], { checked: false });
          setFailure(row.skill.name + ' · ' + t(key + 'baselineMismatch'));
          return;
        }
        verified.push({ row, skill: snapshot.skill });
      }
      for (const { row, skill } of verified) {
        if (controller.signal.aborted) return;
        if (sessions.has(row.key)) continue;
        try {
          const session = await workbench.importDiagnosisPlan(projectId, run.id, skill, row.selection, controller.signal);
          if (controller.signal.aborted) return;
          sessions.set(row.key, session.id);
          setPrepared(new Map(sessions));
          setErrors(previous => {
            const next = new Map(previous);
            next.delete(row.key);
            return next;
          });
        } catch (error) {
          if (controller.signal.aborted) return;
          setErrors(previous => new Map(previous).set(row.key, errorMessage(error)));
        }
      }
      if (targets.every(row => sessions.has(row.key))) {
        setGenerated(targets.map(row => ({
          sessionId: sessions.get(row.key)!, skill: row.skill, findingCount: row.selected.length,
        })));
      }
    } catch (error) {
      if (!controller.signal.aborted) setFailure(errorMessage(error));
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const editor = <>
    <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border bg-background-secondary px-5 py-3 text-xs">
      <label className="inline-flex items-center gap-3 font-medium">
        <input type="checkbox" className="size-4 accent-primary" disabled={busy || !ready.length}
          ref={node => { if (node) node.indeterminate = targets.length > 0 && targets.length < ready.length; }}
          checked={!!ready.length && targets.length === ready.length}
          onChange={e => edit(ready.map(row => row.id), { checked: e.currentTarget.checked })} />
        {t('team.selectEligible')}
      </label>
      <span className="text-foreground-muted">{t('team.readyCount', { total: rows.length + unresolved.length, count: ready.length })}</span>
    </div>
    <div className={columns + ' hidden px-5 py-3 text-xs text-foreground-muted md:grid'}>
      <span className="pl-7">{t(key + 'targetSkill')}</span><span>{t(key + 'executionVersion')}</span>
      <span>{t('team.findings')}</span><span className="text-right">{t(key + 'constraints')}</span>
    </div>
    {rows.map(row => <SkillRow key={row.id} row={row} busy={busy} edit={patch => edit([row.id], patch)}
      inspect={mode => setInspection({ id: row.id, mode })} reload={() => setRetry(i => i + 1)} />)}
    {unresolved.map(s => <div key={s.traceId + s.spanId} className="flex flex-wrap items-center gap-3 border-t border-border px-5 py-4 text-xs">
      <input type="checkbox" aria-label={s.name} disabled className="size-4" />
      <b className="break-all">{s.name}</b> · {s.agent}
      <span className="text-foreground-muted">{t('team.versionUnavailable')}</span>
      <Link className="ml-auto text-primary" href={'/trace/' + encodeURIComponent(s.traceId) + '?spanId=' + encodeURIComponent(s.spanId)}>
        {t('team.open')} ↗</Link>
    </div>)}
    {!actionable && <p className="border-t border-border px-5 py-3 text-xs text-foreground-muted">
      {t(rows.length ? 'team.noLinkedIssues' : 'team.needsVersion')}</p>}
    {targets.some(row => errors.has(row.key)) && <div className="space-y-2 border-t border-border px-5 py-3 text-xs">
      <p role="status">{t('team.planResults', { count: successes.length, total: targets.length })}</p>
      {targets.map(row => {
        const id = prepared.get(row.key);
        const error = errors.get(row.key);
        if (!id && !error) return null;
        return <div className="flex flex-wrap items-center gap-2 break-all" key={row.key}>
          <b>{row.skill.name}</b>
          {id ? <Link href={teamPlanHref(id)} className="text-primary">{t(key + 'openCopilotPlan')} ↗</Link> : <>
            <span role="alert" className="text-error">{error}</span>
            <Button size="sm" variant="outline" disabled={!canSubmit} onClick={() => void generate(row)}>{t('team.retryOne')}</Button>
          </>}
        </div>;
      })}
    </div>}
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4">
      <div className="space-y-1" aria-live="polite">
        <p className="font-medium">{t('team.selectedSkills', { count: targets.length, total: selectedCount })}</p>
        {actionable && <p className="text-xs text-foreground-muted">
          {targets.length ? t('team.reviewPlans', { count: targets.length }) : t(ready.length ? 'team.checkRows' : 'team.pickFirst')}</p>}
        {(failure || conflict) && <p role="alert" className="text-xs text-error">{failure || t('team.conflict')}</p>}
      </div>
      <Button type="button" disabled={!canSubmit} onClick={() => setConfirming(true)}>
        <Sparkles className="size-4" aria-hidden />{busy ? t('team.generating') : t('diagnosis.skillsVerification.generate')}
      </Button>
    </footer>
  </>;
  return <section aria-labelledby={planId + '-title'} className="min-w-0 shrink-0 overflow-hidden rounded-lg border border-border bg-card text-sm">
    <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className="hidden size-9 shrink-0 items-center justify-center rounded-xl border border-primary-border bg-primary-subtle text-primary sm:flex">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <div className="space-y-1">
          <h2 id={planId + '-title'} className="text-base font-semibold">{t('diagnosis.skillsVerification.title')}</h2>
          <p className="text-xs text-foreground-muted">
            {generated ? t('team.reviewHint') : expanded ? t('team.selectHint')
              : t('team.collapsed', { total: rows.length + unresolved.length, count: targets.length })}
          </p>
        </div>
      </div>
      <Button type="button" variant="outline" className="group ml-auto text-primary" aria-controls={planId}
        aria-expanded={expanded} disabled={busy} onClick={() => setExpanded(open => !open)}>
        <WandSparkles aria-hidden />{t('team.plan')}<ChevronDown className="group-aria-expanded:rotate-180" aria-hidden />
      </Button>
    </header>
    <div id={planId} hidden={!expanded}>
      {generated ? <GeneratedPlans plans={generated} adjust={() => setGenerated(undefined)} /> : editor}
    </div>
    {history(prepared.size)}
    {inspection && inspected && <SkillInspector row={inspected} mode={inspection.mode} close={() => setInspection(undefined)}
      save={constraints => { edit([inspected.id], { constraints }); setInspection(undefined); }} />}
    <Dialog open={confirming} onOpenChange={setConfirming}>
      <DialogContent className="max-w-xl grid-cols-1">
        <DialogTitle>{t('team.confirmTitle')}</DialogTitle>
        <DialogDescription>{t('team.selectedSkills', { count: targets.length, total: selectedCount })}</DialogDescription>
        <div className="min-w-0 divide-y divide-border rounded-md border border-border px-3">
          {targets.map(row => <div className="space-y-2 break-words py-3 text-xs" key={row.id}>
            <b className="break-all text-sm">{row.skill.name} · v{row.skill.version} · {row.skill.digest?.split(':').at(-1)?.slice(0, 8)}</b>
            <ul className="list-disc space-y-1 pl-4">{row.selected.map(f => <li key={f.index} className="whitespace-pre-wrap">{f.explanation.split('\n')[0]}</li>)}</ul>
            {row.selection.constraints && <p className="whitespace-pre-wrap rounded bg-background-secondary p-2">
              {t(key + 'constraints')} · {row.selection.constraints}</p>}
          </div>)}
        </div>
        <p className="text-xs text-foreground-muted">{t('team.submitScope')}</p>
        <DialogFooter className="flex-wrap">
          <Button variant="outline" onClick={() => setConfirming(false)}>{t('team.adjust')}</Button>
          <Button disabled={!canSubmit} onClick={() => void generate()}>{t('team.confirmPlans')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}

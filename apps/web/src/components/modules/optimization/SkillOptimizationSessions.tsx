'use client';

import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { ArrowRight, ArrowUp, AtSign, Check, ClipboardList, Ellipsis, FileDiff, History, MessagesSquare, SquarePen } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/shared/ui/dialog';
import type { OptimizationPoint } from '@/lib/api/modules/optimization/optimization';
import { CheckCircle2, ChevronDown, Circle, FileSearch, Loader2, Send, Square, Upload, XCircle } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { copilotTranscriptClass, CopilotMessage, CopilotPhaseLabel } from '@/components/modules/optimization/CopilotTranscript';
import { saveSkillZip } from '@/lib/modules/optimization/download-skill-zip';
import { createSkillCandidateClient, type SkillCandidate } from '@/lib/api/modules/optimization/skill-candidates';
import { createSkillWorkbenchClient } from '@/lib/api/modules/optimization/skill-workbench';
import { createSkillWorkflowApi } from '@/lib/api/modules/optimization/skill-workflows';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { diagnosisOptimizationSteps } from '@/lib/modules/optimization/diagnosis-optimization-progress';
import { DraftVerification } from './DraftVerification';
import {
  createSkillOptimizationSessionApi, isRepairSession, skillOptimizationFeedbackLimit, type DiagnosisOptimizationRun, type OptimizationDraft, type OptimizationDraftVerification, type OptimizationIteration, type OptimizationPlan, type OptimizationSession, type OptimizationPlanItem, type PlanItemUpdate,
} from '@/lib/api/modules/optimization/skill-optimization-session';

const api = createSkillOptimizationSessionApi();
const candidates = createSkillCandidateClient();
const workbench = createSkillWorkbenchClient();
const diagnosisCopy = 'optimization.diagnosisCopilot.';
const copilotLabel = 'Skill Copilot';
const generator = createSkillWorkflowApi();
const userOptimizationStop = Symbol('user-optimization-stop');
type SubmittedExchange = { sessionId: string; request: string; after: number; reply?: string; verification?: OptimizationDraftVerification };
const routeLabels = (t: Translate) => ({ core: t('optimization.skillOptimizationSessions.coreChange'), reference: t('optimization.skillOptimizationSessions.referenceDocumentation'), backlog: t('optimization.skillOptimizationSessions.defer') });
const itemLabels = (t: Translate) => ({ pending: t('optimization.skillOptimizationSessions.pending'), conflict: t('optimization.skillOptimizationSessions.awaitingResolution'), dismissed: t('optimization.skillOptimizationSessions.discarded'), deferred: t('optimization.skillOptimizationSessions.deferred'), applied: t('optimization.skillOptimizationSessions.applied') });
const planLabels = (t: Translate) => ({ running: t('optimization.skillOptimizationSessions.consolidating'), draft: t('optimization.skillOptimizationSessions.readyToRun'), failed: t('optimization.skillOptimizationSessions.consolidationFailed'), confirmed: t('optimization.skillOptimizationSessions.confirmed'), applied: t('optimization.skillOptimizationSessions.applied') });

function isExecutableItem(item: OptimizationPlanItem) {
  return (item.route === 'core' || item.route === 'reference') && item.status === 'pending';
}

function isExecutablePlan(plan?: OptimizationPlan | null): plan is OptimizationPlan {
  return Boolean(plan && (plan.status === 'draft' || plan.status === 'confirmed') && plan.items.some(isExecutableItem));
}

function isDiagnosisRunActive(run?: DiagnosisOptimizationRun) {
  return run?.state === 'queued' || run?.state === 'running';
}

const diagnosisSteps = ['evidence', 'generate', 'check', 'report'] as const;
const diagnosisStepIcons = { done: CheckCircle2, failed: XCircle, running: Loader2, waiting: Circle, stopped: Square };
const diagnosisStepStyles = {
  done: 'text-success', failed: 'text-error', running: 'text-primary', waiting: 'text-foreground-muted', stopped: 'text-foreground-muted',
};

function DiagnosisStepList({ run }: { run: DiagnosisOptimizationRun }) {
  const { t, localeTag } = useI18n();
  const statuses = diagnosisOptimizationSteps(run);
  const behavior = run.events.findLast(event => event.kind === 'behavior');
  const score = (value: number) => value.toLocaleString(localeTag, { maximumFractionDigits: 2 });
  const behaviorResult = behavior?.status === 'completed' ? t(diagnosisCopy + (behavior.result.passed ? 'behaviorPassed' : 'behaviorFailed'), {
    before: score(behavior.result.sourceScore),
    after: score(behavior.result.candidateScore),
  }) : behavior?.status === 'failed' ? t(diagnosisCopy + 'behaviorError', { message: behavior.error.message })
    : behavior?.status === 'skipped' ? t(diagnosisCopy + 'behaviorSkipped.' + behavior.reason)
      : behavior?.status === 'running' ? t(diagnosisCopy + 'behaviorRunning') : undefined;
  return <ol className="divide-y divide-border overflow-hidden rounded-md border border-border"
    aria-label={t(diagnosisCopy + 'steps.title')}>
    {diagnosisSteps.map((step, index) => {
      const status = statuses[index];
      const Icon = diagnosisStepIcons[status];
      return <li key={step} aria-current={status === 'running' ? 'step' : undefined} className="flex items-center gap-2 px-2.5 py-2">
        <Icon aria-hidden className={'size-4 shrink-0 ' + diagnosisStepStyles[status] + (status === 'running' ? ' motion-safe:animate-spin' : '')} />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium">{t(diagnosisCopy + 'steps.' + step)}</p>
          <p className="text-[10px] leading-4 text-foreground-muted">{t(diagnosisCopy + 'steps.' + step + 'Hint')}</p>
          {step === 'check' && behaviorResult && <p className={'mt-0.5 text-xs ' + diagnosisStepStyles[status]} aria-live="polite">
            {behaviorResult}
          </p>}
        </div>
        <span className={'shrink-0 text-[10px] ' + diagnosisStepStyles[status]}>{t(diagnosisCopy + 'steps.' + status)}</span>
      </li>;
    })}
  </ol>;
}

function DiagnosisProgress({ run, stop, pending }: { run: DiagnosisOptimizationRun; stop: () => void; pending: boolean }) {
  const { t } = useI18n();
  const active = isDiagnosisRunActive(run);
  return <section aria-label={t(diagnosisCopy + 'progress')} className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="flex items-center gap-2 font-medium" role="status">
        {active && <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden />}
        {t(diagnosisCopy + run.state)}
      </p>
      {active && <Button type="button" size="sm" variant="outline" disabled={pending} onClick={stop}>
        <Square className="size-3.5" aria-hidden />{t('optimization.skillOptimizationSessions.stopOptimization')}
      </Button>}
    </div>
    <ol className="space-y-2" aria-live="polite">
      {run.events.filter(event => event.kind !== 'behavior').map(event => <li key={event.sequence} className="break-words rounded-md bg-background-secondary px-2.5 py-1.5">
        {event.kind === 'tool' && <details>
          <summary className={event.status === 'error' ? 'cursor-pointer text-error' : 'cursor-pointer text-foreground-secondary'}>
            {t(diagnosisCopy + (event.status === 'completed' ? 'toolCompleted' : 'toolError'), {
              tool: event.tool === 'read' || event.tool === 'write' || event.tool === 'edit'
                ? t(diagnosisCopy + 'tool.' + event.tool) : event.tool,
            })}
            {event.path && <> · <code>{event.path}</code></>}
            <ChevronDown className="ml-1 inline size-3" aria-hidden />
          </summary>
          <p className="mt-1 text-foreground-muted">{t(diagnosisCopy + 'toolName')}{' · '}<code>{event.tool}</code></p>
        </details>}
        {event.kind === 'files' && <><p className="font-medium">{t(diagnosisCopy + 'changedFiles')}</p>
          <ul className="mt-1 space-y-1">{event.files.map(({ path, change }) => <li key={path}>
            <code>{path}</code>{' · '}{t(diagnosisCopy + change)}
          </li>)}</ul></>}
        {event.kind === 'verification' && <><p className="font-medium">{t(diagnosisCopy + 'verification')}</p>
          <DraftVerification verification={event.verification} /></>}
      </li>)}
    </ol>
    <DiagnosisStepList run={run} />
    {run.error && <p className="break-words text-error" role="alert">
      {run.error.message} · {run.error.code}{' · '}{run.error.error_id}
    </p>}
  </section>;
}

function OptimizationPlanOverview({ plan }: { plan: OptimizationPlan }) {
  const { t } = useI18n();
  const copy = 'optimization.skillOptimizationSessions.';
  const running = plan.status === 'running';
  const executable = plan.items.filter(isExecutableItem);
  const conflicts = plan.items.filter(item => item.status === 'conflict').length;
  const backlog = plan.items.filter(item => item.route === 'backlog').length;
  return <div className="my-2 min-w-0 max-w-full rounded-md border border-border bg-background-secondary p-2.5 text-[11px] text-foreground-secondary">
    <div className="flex min-w-0 flex-wrap items-center gap-2" role="status">
      {running ? <Loader2 className="size-3.5 shrink-0 text-primary motion-safe:animate-spin" aria-hidden />
        : <CheckCircle2 className="size-3.5 shrink-0 text-primary" aria-hidden />}
      <b className="text-foreground">{t(copy + (running ? 'consolidating' : 'planConsolidated'))}</b>
      {!running && <span className="ml-auto text-foreground-muted">{t(copy + 'planPointCount', { count: plan.items.length })}</span>}
    </div>
    {!running && <>
      <div className="mt-2 flex flex-wrap gap-1.5 text-[10px]">
        <span className="rounded bg-primary-subtle px-1.5 py-0.5 text-primary">{t(copy + 'planExecuteCount', { count: executable.length })}</span>
        {conflicts > 0 && <span className="rounded bg-warning-subtle px-1.5 py-0.5 text-warning">{t(copy + 'planConflictCount', { count: conflicts })}</span>}
        {backlog > 0 && <span className="rounded bg-background px-1.5 py-0.5 text-foreground-muted">{t(copy + 'planBacklogCount', { count: backlog })}</span>}
      </div>
      {executable.length > 0 && <ul className="mt-2 space-y-1">
        {executable.slice(0, 5).map(item => <li key={item.id} className="break-words [overflow-wrap:anywhere]">
          • {item.title}{item.targetFile ? ` · ${item.targetFile}` : ''}
        </li>)}
        {executable.length > 5 && <li className="text-foreground-muted">{t(copy + 'planRemainingCount', { count: executable.length - 5 })}</li>}
      </ul>}
    </>}
  </div>;
}

export interface OptimizationStartRequest {
  sessionId: string;
  feedback: string;
}

function PlanItemEditor({ item, readOnly, locked, update }: {
  item: OptimizationPlanItem; readOnly: boolean; locked: boolean; update: (input: PlanItemUpdate) => void;
}) {
  const { t } = useI18n();
  return <li className="space-y-2 rounded-md border border-border p-3 text-sm">
    <p className="font-medium">{item.rank}. {item.title}
      {(!readOnly || !isExecutableItem(item)) && <> · {itemLabels(t)[item.status]}</>}
    </p>
    {item.sourceFinding && <div className="space-y-1 text-xs text-foreground-secondary">
      <p>{t(diagnosisCopy + 'finding', { number: item.sourceFinding.index + 1 })}</p>
      {item.sourceFinding.evidence?.map(({ traceId, artifact }, index) => traceId
        ? <Link key={index} href={'/trace/' + encodeURIComponent(traceId)} title={traceId}
          className="block break-all text-primary hover:underline">{t(diagnosisCopy + 'traceEvidence', { traceId: traceId.slice(0, 8) })}</Link>
        : <p key={index} className="break-all">{artifact.id}</p>)}
    </div>}
    {item.targetFile && <p className="break-all text-xs text-foreground-muted">
      {readOnly && isExecutableItem(item) && <>{t(diagnosisCopy + 'targetFile')}{' · '}</>}<code>{item.targetFile}</code>
    </p>}
    {item.rationale && <p className="whitespace-pre-wrap text-foreground-muted">{item.rationale}</p>}
    {item.conflictNote && <p className="whitespace-pre-wrap">{item.conflictNote}</p>}
    {!readOnly && item.status !== 'applied' && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const route = form.get('route') as PlanItemUpdate['route'];
      const status = form.get('status') as PlanItemUpdate['status'] | '';
      const note = String(form.get('conflictResolution') ?? '').trim();
      const changes = {
        ...(route !== item.route && { route }),
        ...(status && { status }),
        ...(status === 'pending' && item.status === 'conflict' && note ? { conflictResolution: note } : {}),
      };
      if (Object.keys(changes).length) update(changes);
    }}>
      <label className="grid gap-1">{t('optimization.skillOptimizationSessions.destination')}<select name="route" defaultValue={item.route} disabled={locked} className={insightSelectClass}>
          {Object.entries(routeLabels(t)).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="grid gap-1">{t('optimization.skillOptimizationSessions.resolution')}<select name="status" defaultValue="" disabled={locked} className={insightSelectClass}>
          <option value="">{t('optimization.skillOptimizationSessions.keepCurrentStatus')}</option>
          <option value="pending">{item.status === 'conflict' ? t('optimization.skillOptimizationSessions.resolveConflict') : t('optimization.skillOptimizationSessions.pending')}</option>
          <option value="deferred">{t('optimization.skillOptimizationSessions.defer')}</option>
          <option value="dismissed">{t('optimization.skillOptimizationSessions.discard')}</option>
        </select>
      </label>
      {item.status === 'conflict' && <label className="grid flex-1 gap-1">{t('optimization.skillOptimizationSessions.resolutionNotes')}<Input name="conflictResolution" disabled={locked} maxLength={1000} />
      </label>}
      <Button type="submit" size="sm" variant="outline" disabled={locked}>{t('optimization.skillOptimizationSessions.saveResolution')}</Button>
    </form>}
  </li>;
}

function DraftPreview({ draft }: { draft: OptimizationDraft }) {
  const { t } = useI18n();
  return <details className="space-y-2">
    <summary className="cursor-pointer">{draft.summary || t('optimization.skillOptimizationSessions.viewDraft')}</summary>
    <ul className="space-y-2">{Object.entries(draft.files).map(([path, contents]) => (
      <li key={path} className="min-w-0 break-words">
        <details>
          <summary className="cursor-pointer break-all font-mono text-primary">{path}</summary>
          <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border border-border p-2">{contents}</pre>
        </details>
      </li>
    ))}</ul>
  </details>;
}

type WorkspaceOptions = {
  zoom: ReactNode;
  readPoints(signal: AbortSignal, repairPlan?: OptimizationPlan): Promise<OptimizationPoint[]>;
  showChat(): void;
  showChanges(): void;
  reviewCandidate(id: string): void;
  render(parts: {
    actions: ReactNode;
    conversation: ReactNode;
    issues: ReturnType<typeof useInsightRead<OptimizationPoint[]>> | null;
    session?: OptimizationSession;
    draft?: OptimizationIteration;
    selectDraft(number: number | null): void;
    quote?: (point: OptimizationPoint) => void;
  }): ReactNode;
};

export function SkillOptimizationSessions({ projectId, name, version, initialSessionId, repairUpdatedAt, repairStatus, workspace, onResolved, onDraftsChanged, onOpenDraft, onOpenCandidate, existingCandidate, embedded = false, quickActions, startRequest, onStartConsumed, generatorSessionId, workbenchHistory }: {
  projectId: string;
  name: string;
  version: number;
  initialSessionId?: string;
  repairUpdatedAt?: string;
  repairStatus?: ReactNode;
  workspace?: WorkspaceOptions;
  onResolved?: () => void;
  onDraftsChanged?: (id: string, drafts?: OptimizationIteration[], showLatest?: boolean, verification?: OptimizationDraftVerification, candidateId?: string) => void;
  onOpenDraft?: (sessionId: string, draftNumber: number, trigger: HTMLButtonElement) => void;
  onOpenCandidate?: (id: string, publishTrigger?: HTMLButtonElement) => void;
  existingCandidate?: SkillCandidate;
  embedded?: boolean;
  quickActions?: (submit: () => void, busy: boolean) => ReactNode;
  startRequest?: OptimizationStartRequest;
  onStartConsumed?: () => void;
  generatorSessionId?: string;
  workbenchHistory?: ReactNode;
}) {
  const { t } = useI18n();
  const [panel, setPanel] = useState<'plan' | 'settings' | 'history' | 'quote'>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState<{ session: string; number: number | null; latest?: number }>();
  const [selectedId, setSelectedId] = useState(initialSessionId ?? '');
  const [revision, refresh] = useState(0);
  const [planRevision, refreshPlan] = useState(0);
  const [pending, setPending] = useState(false);
  const [phase, setPhase] = useState<'running' | 'saving'>();
  const [stoppedSessionId, setStoppedSessionId] = useState<string>();
  const [failure, setFailure] = useState<{ error: unknown }>();
  const [feedback, setFeedback] = useState('');
  const [streamText, setStreamText] = useState('');
  const [lastSession, setLastSession] = useState<OptimizationSession>();
  const [lastPlan, setLastPlan] = useState<{ scope: string; value: OptimizationPlan | null }>();
  const [submittedExchange, setSubmittedExchange] = useState<SubmittedExchange>();
  const [submittedPlan, setSubmittedPlan] = useState<{ sessionId: string; plan: OptimizationPlan }>();
  const transcript = useRef<HTMLOListElement>(null);
  const followOutput = useRef(true);
  const [unsavedDraft, setUnsavedDraft] = useState<{ sessionId: string; draft: OptimizationDraft }>();
  const [linkedCandidate, setLinkedCandidate] = useState<{ sessionId: string; id: string }>();
  const [publication, setPublication] = useState<{ name: string; version: number }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  // A v0 repair is bound to one workbench snapshot, never to a name-wide session list.
  const snapshot = !!workspace && version === 0;
  const listed = useInsightRead(useCallback((signal: AbortSignal) => api.list(projectId, name, version, signal),
    [projectId, name, version, revision]), !embedded && !snapshot, JSON.stringify([projectId, name, version]));
  const id = selectedId || listed?.data?.sessions[0]?.id || '';
  const loaded = useInsightRead(useCallback((signal: AbortSignal) => api.detail(projectId, id, signal),
    [projectId, id, revision, repairUpdatedAt]), !!id, embedded ? undefined : id);
  const retryableRead = loaded && !loaded.data && (!(loaded.error instanceof ApiRequestError) || loaded.error.details.retryable);
  const loadedSession = loaded?.data?.session ?? (embedded && (!loaded || retryableRead) ? lastSession : undefined);
  const session = loadedSession?.skillName === name && loadedSession.baseVersion === version && loadedSession.id === id
    ? loadedSession : undefined;
  const diagnosisSource = session?.diagnosisSource;
  const repair = !!workspace && isRepairSession(id);
  const diagnosisRun = session?.diagnosisRun;
  const diagnosisRunning = isDiagnosisRunActive(diagnosisRun);
  useEffect(() => {
    if (!diagnosisRunning || pending || !loaded || (loaded.error && !retryableRead)) return;
    const timer = setTimeout(() => refresh(value => value + 1), 1000);
    return () => clearTimeout(timer);
  }, [diagnosisRunning, loaded, pending, retryableRead]);
  const generation = useInsightRead(useCallback((signal: AbortSignal) => generator.getSession(projectId, generatorSessionId ?? '', signal),
    [projectId, generatorSessionId]), embedded && Boolean(generatorSessionId));
  const generationMessages = generation?.data?.session.messages;
  const exchange = session && submittedExchange?.sessionId === id ? submittedExchange : undefined;
  const savedExchange = exchange?.reply !== undefined && loaded?.data?.session.messages
    .slice(exchange.after).some((message, index, messages) => {
      const request = messages[index - 1];
      return message.role === 'agent' && message.content === exchange.reply && request?.role === 'user'
        && (!exchange.request || request.content === exchange.request);
    });
  const visibleExchange = savedExchange ? undefined : exchange;
  const awaitingHistory = visibleExchange?.reply !== undefined;
  const busy = pending || awaitingHistory;
  useEffect(() => {
    if (embedded && loaded?.data) setLastSession(loaded.data.session);
    if (savedExchange) setSubmittedExchange(current => current === exchange ? undefined : current);
  }, [embedded, loaded, savedExchange, exchange]);
  useEffect(() => {
    const viewport = transcript.current;
    if (viewport && followOutput.current) viewport.scrollTop = viewport.scrollHeight;
  }, [generationMessages, pending, session?.messages, session?.iterations, visibleExchange, streamText, submittedPlan, diagnosisRun?.events.length]);
  useEffect(() => {
    const verification = session?.diagnosisRun?.events.findLast(event => event.kind === 'verification')?.verification;
    onDraftsChanged?.(id, session?.iterations, session?.diagnosisRun?.state === 'succeeded', verification, session?.diagnosisRun?.candidateId);
  }, [id, onDraftsChanged, session]);
  const planScope = JSON.stringify([projectId, id, name, version]);
  const readPlan = useCallback(async (signal: AbortSignal) => {
    const result = await api.getPlan(projectId, id, signal);
    if (!signal.aborted) setLastPlan({ scope: planScope, value: result.plan });
    return result;
  }, [projectId, id, planScope, planRevision, repairUpdatedAt]);
  const planState = useInsightRead(readPlan, !!session, planScope);
  const planError = planState?.error;
  const canRetryPlan = planError !== undefined && (!(planError instanceof ApiRequestError) || planError.details.retryable);
  const plan = planState?.data ? planState.data.plan :
    (!planState || canRetryPlan) && lastPlan?.scope === planScope ? lastPlan.value : undefined;
  const planReady = Boolean(planState?.data && !planState.retained);
  const readPoints = workspace?.readPoints;
  const repairPlan = repair ? plan ?? undefined : undefined;
  const readyForPoints = repair ? !!planState?.data || !!repairPlan : !!id || !!listed?.data;
  const pointState = useInsightRead(useCallback(async (signal: AbortSignal) => {
    if (!readPoints) return [];
    if (repair && !repairPlan) throw createUiError('optimization.workspace.missingRepairPlan');
    return readPoints(signal, repairPlan);
  }, [readPoints, repair, repairPlan]), !!readPoints && readyForPoints);
  // Session errors are already shown in the transcript.
  const sessionFailed = id ? loaded && !session : listed?.error;
  const issues = sessionFailed ? null : repair && !repairPlan && planError ? { error: planError } : pointState;
  const repairRunning = repair && plan?.status === 'running';
  // A repair can finish between the session read and the plan poll.
  const missingRepairResult = repair && !!session && (
    (plan?.status === 'applied' && !session.iterations.length) ||
    (plan?.status === 'failed' && !session.messages.some(message => message.role === 'agent'))
  );
  useEffect(() => {
    if (missingRepairResult) refresh(value => value + 1);
  }, [id, missingRepairResult]);

  useEffect(() => {
    if (plan?.status !== 'running' || pending || !planState || planState.retained) return;
    const timer = setTimeout(() => refreshPlan(value => value + 1), 2500);
    return () => clearTimeout(timer);
  }, [plan?.status, planState, pending]);

  async function run(operation: (signal: AbortSignal) => Promise<void>, updatesPlan = false) {
    if (active.current || awaitingHistory) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFailure(undefined);
    setStoppedSessionId(undefined);
    try {
      await operation(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ error });
    } finally {
      active.current = null;
      if (!controller.signal.aborted || controller.signal.reason === userOptimizationStop) {
        setPending(false);
        refresh(value => value + 1);
        if (updatesPlan) refreshPlan(value => value + 1);
      }
    }
  }

  function diagnosisAction(action: Parameters<typeof workbench.diagnosisOptimization>[2]) {
    if (!diagnosisSource) return;
    void run(async signal => {
      await workbench.diagnosisOptimization(projectId, diagnosisSource.workbenchId, action, signal);
    });
  }

  async function saveDraft(sessionId: string, draft: OptimizationDraft, signal: AbortSignal) {
    const { iteration } = await api.saveDraft(projectId, sessionId, draft, signal);
    if (signal.aborted) return;
    setUnsavedDraft(undefined);
    if (iteration.resolvedIssueIds?.length) {
      await api.resolvePoints(projectId, name, iteration.resolvedIssueIds, sessionId, signal);
      if (!signal.aborted) onResolved?.();
    }
  }

  async function preparePlan(signal: AbortSignal) {
    const current = planReady ? plan : (await api.getPlan(projectId, id, signal)).plan;
    let selected = current?.status === 'running' || isExecutablePlan(current)
      ? current : (await api.createPlan(projectId, id, name, version, signal)).plan;
    for (let attempt = 0; selected?.status === 'running' && attempt < 180; attempt++) {
      signal.throwIfAborted();
      setSubmittedPlan({ sessionId: id, plan: selected });
      const wait = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
      if (!wait.aborted) await new Promise<void>(resolve => wait.addEventListener('abort', () => resolve(), { once: true }));
      signal.throwIfAborted();
      selected = (await api.getPlan(projectId, id, signal)).plan;
    }
    signal.throwIfAborted();
    if (selected?.status === 'running') throw createUiError('optimization.skillOptimizationSessions.planTimedOut');
    if (selected?.error) throw new ApiRequestError(500, selected.error);
    if (!isExecutablePlan(selected)) throw createUiError('optimization.skillOptimizationSessions.noExecutablePoints');
    return selected;
  }

  function selectSessionId(next: string) {
    setSelectedId(next);
    setPreview(undefined);
    if (!workspace) return;
    const url = new URL(window.location.href);
    if (next) url.searchParams.set('sessionId', next);
    else url.searchParams.delete('sessionId');
    url.hash = '';
    window.history.replaceState(null, '', url);
  }

  function send(text: string, options?: { planId?: string; usePlanIfBlank?: boolean }) {
    const userFeedback = text.trim();
    if (!session || (!options?.planId && !userFeedback && !options?.usePlanIfBlank)) return;
    const source = repair ? session.iterations.at(-1) : undefined;
    if (repair && (!source || !window.confirm(t('optimization.workspace.confirmContinue')))) return;
    const sent = { sessionId: id, request: userFeedback, after: session.messages.length };
    void run(async signal => {
      setPhase('running');
      setStreamText('');
      let reply = '';
      let received = false;
      try {
        if (embedded) {
          followOutput.current = true;
          setSubmittedExchange(sent);
          setFeedback(current => current.trim() === userFeedback ? '' : current);
        }
        const selected = options?.planId ? plan : !userFeedback ? await preparePlan(signal) : undefined;
        const planId = options?.planId ?? selected?.id;
        if (selected) setSubmittedPlan({ sessionId: id, plan: selected });
        let threadId = id;
        if (source) {
          const created = await api.create(projectId, name, version, signal);
          threadId = created.session.id;
          await api.saveDraft(projectId, threadId, { summary: source.summary, files: source.files }, signal);
          signal.throwIfAborted();
          selectSessionId(threadId);
        }
        const draft = await api.chat(projectId, {
          threadId, skillName: name, baseVersion: version, userFeedback, ...(planId && { planId }),
        }, delta => {
          if (!signal.aborted) { reply += delta; setStreamText(reply); }
        }, signal);
        signal.throwIfAborted();
        received = true;
        if (embedded) {
          const savedReply = reply || draft?.summary;
          setSubmittedExchange(savedReply ? { ...sent, reply: savedReply, verification: draft?.verification } : undefined);
          setStreamText('');
        } else {
          setFeedback(current => current.trim() === userFeedback ? '' : current);
        }
        if (draft) {
          setPhase('saving');
          setUnsavedDraft({ sessionId: threadId, draft });
          await saveDraft(threadId, draft, signal);
        }
        setStreamText('');
      } catch (error) {
        if (!signal.aborted || signal.reason === userOptimizationStop) {
          setStreamText('');
          if (embedded && !received) {
            setSubmittedExchange(undefined);
            setFeedback(current => current ? current : text);
          }
        }
        throw error;
      } finally {
        if (!signal.aborted || signal.reason === userOptimizationStop) {
          setPhase(undefined);
          setSubmittedPlan(undefined);
        }
      }
    }, true);
  }

  function stopOptimization() {
    if (phase !== 'running' || !active.current) return;
    active.current.abort(userOptimizationStop);
    setStreamText('');
    setStoppedSessionId(id);
  }

  const startFromWorkbench = useEffectEvent((text: string) => {
    setFeedback(text);
    send(text, { usePlanIfBlank: true });
    onStartConsumed?.();
  });
  const readySessionId = session?.id;
  useEffect(() => {
    if (startRequest && startRequest.sessionId === readySessionId) startFromWorkbench(startRequest.feedback);
  }, [startRequest, readySessionId]);

  const copy = 'optimization.skillOptimizationSessions.';
  function adopt(draft: OptimizationIteration) {
    if (repair) {
      setPanel(undefined);
      workspace?.reviewCandidate(id);
      return;
    }
    if (!window.confirm(t(copy + 'adoptDraftAsANewActiveVersionThe', { draftNumber: draft.draftNumber }))) return;
    setPanel(undefined);
    void run(async signal => {
      const saved = await api.applyDraft(projectId, id, draft.draftNumber, signal);
      if (!signal.aborted) setPublication({ name: saved.skill.name, version: saved.version.version });
    }, true);
  }
  const notices = <>
    {failure && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    {stoppedSessionId === id && <p role="status" className="text-xs text-foreground-muted">{t('optimization.skillOptimizationSessions.requestStopped')}</p>}
    {publication && <p role="status" className="text-sm">{t('optimization.skillOptimizationSessions.adoptedAndActivated') + ' '}<Link className="text-primary hover:underline"
      href={`/skill-detail?${new URLSearchParams({ name: publication.name, version: String(publication.version) })}`}>v{publication.version}</Link>。</p>}
  </>;
  const planPanel = session && (
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {(diagnosisSource || !embedded) && <h3 className="font-medium">
            {t(diagnosisSource ? diagnosisCopy + 'planTitle' : 'optimization.skillOptimizationSessions.optimizationPlan')}
          </h3>}
          {!diagnosisSource && !repair && <Button size="sm" variant="outline" disabled={busy || !planReady || plan?.status === 'running'} onClick={() => void run(async signal => {
            await api.createPlan(projectId, id, name, version, signal);
          }, true)}>{t('optimization.skillOptimizationSessions.consolidateOptimizationPoints')}</Button>}
        </div>
        {diagnosisSource && <div className="space-y-1 text-xs text-foreground-secondary">
          <Link className="text-primary hover:underline" href={'/diagnosis/runs/' + encodeURIComponent(diagnosisSource.id)}>
            {t(diagnosisCopy + 'sourceReport')}
          </Link>
          <p>{t('diagnosis.runParity.executionVersion')}{' v' + version}</p>
          {diagnosisSource.constraints && <p className="whitespace-pre-wrap break-words">
            {t('diagnosis.runParity.constraints')}{' · '}{diagnosisSource.constraints}
          </p>}
        </div>}
        {(!plan || planError !== undefined) && <InsightReadState state={planState} loading={t('optimization.skillOptimizationSessions.loadingPlan')} />}
        {canRetryPlan && <Button type="button" size="sm" variant="outline" disabled={pending}
          onClick={() => refreshPlan(value => value + 1)}>{t('optimization.skillOptimizationSessions.retryPlanRead')}</Button>}
        {planReady && !plan && <p className="text-sm text-foreground-muted">{t('optimization.skillOptimizationSessions.noPlanToRun')}</p>}
        {plan && <>
          <p className="text-sm text-foreground-muted" role="status">{diagnosisRun && plan.status === 'draft'
            ? t('optimization.skillOptimizationSessions.confirmed') : planLabels(t)[plan.status]}</p>
          {!diagnosisSource && !submittedPlan && (plan.status === 'draft' || plan.status === 'confirmed') && <OptimizationPlanOverview plan={plan} />}
          {plan.error && <p role="alert" className="text-sm text-error">
            {plan.error.message} · {plan.error.code}{' ' + t('optimization.skillCandidateRecords.errorId') + ' '}{plan.error.error_id}{' ' + t('optimization.skillCandidateRecords.requestId') + ' '}{plan.error.request_id}
          </p>}
          {!!plan.items.length && <ul className="space-y-2">{plan.items.map(item => (
            <PlanItemEditor item={item} readOnly={!!diagnosisSource || repair} key={JSON.stringify([item.id, item.route, item.status])}
              locked={busy || !planReady || plan.status === 'applied' || plan.status === 'running'} update={input => void run(async signal => {
                await api.updatePlanItem(projectId, item.id, input, signal);
              }, true)} />
          ))}</ul>}
          {!repair && isExecutablePlan(plan) && (diagnosisSource
            ? (!diagnosisRun || ['failed', 'cancelled'].includes(diagnosisRun.state)) && <Button size="sm" variant="default" className="h-8 px-3 font-medium"
              disabled={busy || !planReady} onClick={() => diagnosisAction({ action: 'execute-diagnosis-plan', planId: plan.id })}>
              {t(diagnosisCopy + (diagnosisRun ? 'retry' : 'confirm'))}
            </Button>
            : <Button size="sm" disabled={busy || !planReady}
              onClick={() => { setPanel(undefined); send(feedback, { planId: plan.id }); }}>{t('optimization.skillOptimizationSessions.executeThisPlan')}</Button>)}
        </>}
      </section>
  );
  const diagnosisProgress = diagnosisRun && <DiagnosisProgress run={diagnosisRun} pending={pending}
    stop={() => diagnosisAction({ action: 'cancel-diagnosis-run', runId: diagnosisRun.id })} />;
  const latestDraft = session?.iterations.at(-1);
  const candidateId = diagnosisRun?.candidateId ?? (linkedCandidate?.sessionId === id ? linkedCandidate.id : existingCandidate?.id);
  const candidateVersion = existingCandidate?.id === candidateId ? existingCandidate?.candidateVersionLabel : undefined;
  const candidateAction = diagnosisSource && latestDraft && (candidateId
    ? onOpenCandidate ? <Button variant="outline" size="sm" onClick={() => onOpenCandidate(candidateId)}>
      <FileSearch className="size-3.5" aria-hidden />{t('optimization.skillOptimizationSessions.viewOptimizationReport')}
    </Button> : <Button variant="outline" size="sm" asChild><Link href={'/skill-opt/' + encodeURIComponent(name) + '/' + version + '#' + encodeURIComponent(candidateId)}>
      <FileSearch className="size-3.5" aria-hidden />{t('optimization.skillOptimizationSessions.viewOptimizationReport')}
    </Link></Button>
    : <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void run(async signal => {
      const candidateId = await workbench.saveDiagnosisCandidate(projectId, diagnosisSource.workbenchId, signal);
      if (signal.aborted) return;
      setLinkedCandidate({ sessionId: id, id: candidateId });
      onOpenCandidate?.(candidateId);
    })}>{t(diagnosisCopy + 'saveCandidate')}</Button>);
  const chosenNumber = preview?.session === id && preview.latest === latestDraft?.draftNumber ? preview.number : undefined;
  const draft = chosenNumber === null ? undefined : session?.iterations.find(item => item.draftNumber === chosenNumber) ?? latestDraft;
  function selectDraft(number: number | null) {
    setPreview({ session: id, number, latest: latestDraft?.draftNumber });
  }
  function showDraft(number: number) {
    setPanel(undefined);
    selectDraft(number);
    workspace?.showChanges();
  }
  const draftPanel = session && (
      <section className="space-y-2">
        {embedded && <h3 className="font-medium">{t(copy + 'draftHistory')}</h3>}
        {unsavedDraft?.sessionId === id && <div className="space-y-2 rounded border border-border p-2 text-sm">
          <DraftPreview draft={unsavedDraft.draft} />
          <Button size="sm" variant="outline" disabled={busy} onClick={() =>
            void run(signal => saveDraft(id, unsavedDraft.draft, signal), true)}>{t('optimization.skillOptimizationSessions.retrySavingDraft')}</Button>
        </div>}
        {candidateAction}
        {!session.iterations.length && <p className="text-sm text-foreground-muted">{t('optimization.skillOptimizationSessions.thisSessionHasNoSavedDrafts')}</p>}
        {!!session.iterations.length && <ul className="space-y-2">{session.iterations.map(draft => (
          <li key={draft.draftNumber} className="space-y-2 rounded border border-border p-2 text-sm">
            <p className="font-medium">{t('optimization.skillOptimizationSessions.draft')}{draft.draftNumber}</p>
            {embedded ? <DraftPreview draft={draft} /> : <>
              <p className="line-clamp-3 break-words text-foreground-secondary">{draft.summary}</p>
              <Button size="sm" variant="outline" onClick={() => showDraft(draft.draftNumber)}>{t('optimization.workspace.changes')}</Button>
            </>}
            {onOpenDraft && <Button size="sm" variant="outline" onClick={event => onOpenDraft(id, draft.draftNumber, event.currentTarget)}>
              <FileSearch className="size-3.5" aria-hidden />{t('optimization.skillOptimizationSessions.viewOptimizationReport')}
            </Button>}
            {!diagnosisSource && !isRepairSession(id) && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async signal => {
              const zip = await candidates.download(projectId, name, version, { sessionId: id, draftNumber: draft.draftNumber }, signal);
              if (!signal.aborted) saveSkillZip(zip, name, 'v' + version + '-draft-' + draft.draftNumber);
            })}>{t('optimization.skillOptimizationSessions.downloadDraftZip')}</Button>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => adopt(draft)}>{t(copy + 'adoptDraft')}</Button>
          </li>
        ))}</ul>}
      </section>
  );

  if (embedded) return <section className="flex min-h-0 min-w-0 flex-1 flex-col">
    <ol ref={transcript} aria-label={t('optimization.skillOptimizationSessions.optimizationConversation')} className={copilotTranscriptClass}
      onScroll={event => {
        const viewport = event.currentTarget;
        followOutput.current = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 2;
      }}>
      {workbenchHistory && <li>{workbenchHistory}</li>}
      {generatorSessionId && (!generation || Boolean(generation.error)) && <li>
        <InsightReadState state={generation} loading={t('optimization.skillGenerator.loadingSessionContent')} />
      </li>}
      {!!generationMessages?.length && <>
        <CopilotPhaseLabel label={t('skillWorkbench.copilot.generationHistory')} />
        {generationMessages.map(message => <CopilotMessage key={'generation-' + message.id} role={message.role} content={message.content} />)}
        <CopilotPhaseLabel label={t('skillWorkbench.copilot.optimizationHistory')} />
      </>}
      {id && (!session || Boolean(loaded?.error)) && <li>
        <InsightReadState state={loaded} loading={t('optimization.skillGenerator.loadingSessionContent')} />
        {loaded?.data && !session && <p role="alert" className="text-sm text-error">
          {t('optimization.skillOptimizationSessions.thisSessionBelongsToADifferentSkillVersion')}
        </p>}
      </li>}
      {session && <li className={diagnosisSource ? 'rounded-lg border border-border bg-card p-3 text-xs' : undefined}>
        {diagnosisSource ? planPanel : <details className="rounded-lg border border-border bg-card p-3 text-xs">
          <summary className="cursor-pointer font-medium">{t('optimization.skillOptimizationSessions.optimizationPlan')}</summary>
          <div className="mt-2">{planPanel}</div>
        </details>}
      </li>}
      {diagnosisProgress && <CopilotMessage role="agent" visibleAgentLabel={copilotLabel} content="">
        {diagnosisProgress}
        {latestDraft && <section className="mt-3 space-y-2 rounded-md border border-border p-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <h3 className="font-medium">{t(diagnosisCopy + 'result')}</h3>
            <span className="text-foreground-muted">v{version} → {candidateVersion ?? t(diagnosisCopy + 'draftLabel', { number: latestDraft.draftNumber })}</span>
          </div>
          <p className="whitespace-pre-wrap break-words text-xs leading-5">{latestDraft.summary}</p>
          <div className="flex flex-wrap items-center gap-2">
            {!candidateId && onOpenDraft && <Button size="sm" variant="outline" onClick={event => onOpenDraft(id, latestDraft.draftNumber, event.currentTarget)}>
              <FileSearch className="size-3.5" aria-hidden />{t('optimization.skillOptimizationSessions.viewOptimizationReport')}
            </Button>}
            {candidateAction}
            {onOpenCandidate && candidateId && existingCandidate?.id === candidateId && existingCandidate.status === 'retest_passed' &&
              <Button size="sm" className="h-8 px-3 font-medium" onClick={event => onOpenCandidate(candidateId, event.currentTarget)}>
                <Upload className="size-3.5" aria-hidden />
                {t('optimization.skillCandidateRecords.publishCandidateVersion', { version: existingCandidate.candidateVersionLabel })}
              </Button>}
          </div>
        </section>}
      </CopilotMessage>}
      {!diagnosisSource && session?.messages.filter(message => !(repairStatus && message.id === id + ':failure')).map(message => <CopilotMessage key={'optimization-' + message.id}
        role={message.role} visibleAgentLabel={copilotLabel} content={message.content}>
        {message.verification && <DraftVerification verification={message.verification} />}
      </CopilotMessage>)}
      {repairStatus && <li>{repairStatus}</li>}
      {visibleExchange?.request && <CopilotMessage role="user" content={visibleExchange.request} />}
      {submittedPlan?.sessionId === id && <li><OptimizationPlanOverview plan={submittedPlan.plan} /></li>}
      {visibleExchange?.reply !== undefined ? <CopilotMessage role="agent" visibleAgentLabel={copilotLabel} content={visibleExchange.reply}>
        {visibleExchange.verification && <DraftVerification verification={visibleExchange.verification} />}
      </CopilotMessage>
        : !diagnosisSource && (streamText || pending) && <CopilotMessage role="agent" visibleAgentLabel={copilotLabel} content={streamText} streaming={pending} />}
      {awaitingHistory && !pending && loaded && <li>
        <Button size="sm" variant="outline" onClick={() => refresh(value => value + 1)}>
          {t('optimization.skillOptimizationSessions.reloadConversation')}
        </Button>
      </li>}
      {(failure || publication || stoppedSessionId === id) && <li>{notices}</li>}
      {session && !diagnosisSource && (unsavedDraft || session.iterations.length > 0) && <li>{draftPanel}</li>}
    </ol>
    {session && !diagnosisSource && <div className="shrink-0">
      {quickActions?.(() => send(feedback, { usePlanIfBlank: true }), busy)}
      <form className="rounded-lg border border-border bg-card p-2" onSubmit={event => {
        event.preventDefault();
        send(feedback, { usePlanIfBlank: true });
      }}>
        <textarea rows={3} aria-label={t('optimization.skillOptimizationSessions.optimizationInstructions')}
          placeholder={t('skillWorkbench.copilot.optimizationPlaceholder')}
          className="w-full resize-none bg-transparent px-1 text-xs leading-5 text-foreground outline-none placeholder:text-foreground-muted disabled:opacity-60"
          value={feedback} disabled={pending && !phase} maxLength={skillOptimizationFeedbackLimit} onChange={event => setFeedback(event.target.value)} />
        <div className="flex justify-end">
          {phase === 'running' ? <Button type="button" size="sm" variant="outline" onClick={stopOptimization}>
            <Square className="size-3.5" aria-hidden />{t('optimization.skillOptimizationSessions.stopOptimization')}
          </Button> : <Button type="submit" size="icon" className="size-8" disabled={busy}
            title={t('optimization.skillOptimizationSessions.submitOptimization')} aria-label={t('optimization.skillOptimizationSessions.submitOptimization')}>
            <Send className="size-3.5" aria-hidden />
          </Button>}
        </div>
      </form>
    </div>}
  </section>;


  if (!workspace) return null;
  const { render, zoom, showChat } = workspace;
  const points = issues?.data?.filter(point => !point.resolvedAt) ?? [];
  const selectSession = (next: string) => {
    selectSessionId(next);
    setPanel(undefined);
    setStreamText('');
    setFeedback('');
    setFailure(undefined);
    setPublication(undefined);
    followOutput.current = true;
  };
  const newSession = () => void run(async signal => {
    const created = await api.create(projectId, name, version, signal);
    if (!signal.aborted) selectSession(created.session.id);
  });
  const quote = session && !snapshot && !diagnosisSource && !busy ? (point: OptimizationPoint) => {
    const text = [point.summary, point.improvementSuggestion].filter(Boolean).join('\n');
    const next = feedback ? feedback + '\n' + text : text;
    if (next.length > skillOptimizationFeedbackLimit) {
      setFailure({ error: createUiError(copy + 'feedbackTooLong', 'WEB_OPTIMIZATION_FEEDBACK_TOO_LONG', { limit: skillOptimizationFeedbackLimit }) });
    } else {
      setFeedback(next);
      setFailure(undefined);
    }
    setPanel(undefined);
    showChat();
    requestAnimationFrame(() => editor.current?.focus({ preventScroll: true }));
  } : undefined;
  const sessionName = session?.title || t(copy + 'untitledSession');
  const title = panel === 'plan' ? t(copy + 'optimizationPlan') : panel === 'settings' ? t('optimization.workspace.manage') :
    panel === 'quote' ? t('optimization.workspace.quote') : t(copy + 'draftHistory');
  const actions = <>
    <Button size="sm" variant="outline" disabled={!session} onClick={() => setPanel('history')} title={t(copy + 'draftHistory')} aria-label={t(copy + 'draftHistory')}>
      <History size={15} /><span className="skopt-history-label">{t(copy + 'draftHistory')}</span>
    </Button>
    <Button size="sm" disabled={!draft || busy || loaded?.retained} onClick={() => draft && adopt(draft)}>
      <Check size={15} />{t(copy + 'adoptDraft')}
    </Button>
  </>;
  const conversation = <>
    <div className="skopt-bar">
      <h2><MessagesSquare />{t(copy + 'optimizationSession')}</h2>
      {!snapshot && <button type="button" className="skopt-icon" disabled={busy} title={t(copy + 'newOptimizationSession')} aria-label={t(copy + 'newOptimizationSession')} onClick={newSession}><SquarePen /></button>}
      {!repair && <button type="button" className="skopt-icon" disabled={!session || busy} title={t('optimization.workspace.manage')} aria-label={t('optimization.workspace.manage')} onClick={() => setPanel('settings')}><Ellipsis /></button>}
      {zoom}
    </div>
    {id && <div className="skopt-session-bar">
      {snapshot ? <span className="truncate" title={sessionName}>{sessionName}</span> :
      <select aria-label={t(copy + 'session')} title={sessionName} value={id} disabled={busy} onChange={event => selectSession(event.target.value)}>
        {!listed?.data?.sessions.some(item => item.id === id) && <option value={id}>{sessionName}</option>}
        {listed?.data?.sessions.map(item => <option value={item.id} key={item.id}>{item.title || t(copy + 'untitledSession')}</option>)}
      </select>}
      <button type="button" disabled={!session} onClick={() => setPanel('plan')}><ClipboardList size={15} />{t(copy + 'optimizationPlan')}
        {plan && <span className="skopt-count">{plan.items.length}</span>}
      </button>
    </div>}
    <ol className="skopt-scroll skopt-transcript" ref={transcript} aria-label={t(copy + 'optimizationConversation')}
      onScroll={event => {
        const el = event.currentTarget;
        followOutput.current = el.scrollHeight - el.clientHeight - el.scrollTop <= 12;
      }}>
      {!snapshot && (!listed || !!listed.error) && <li><InsightReadState state={listed} loading={t(copy + 'loadingOptimizationSessions')} /></li>}
      {!id && listed?.data && <li className="skopt-empty"><Button size="sm" variant="outline" disabled={busy} onClick={newSession}>
        <SquarePen size={15} />{t(copy + 'newOptimizationSession')}
      </Button></li>}
      {id && !session && <li>
        <InsightReadState state={loaded} loading={t('optimization.skillGenerator.loadingSessionContent')} />
        {loaded?.data && <p role="alert" className="text-sm text-error">{t(copy + 'thisSessionBelongsToADifferentSkillVersion')}</p>}
      </li>}
      {diagnosisProgress && <li>{diagnosisProgress}</li>}
      {repairRunning && <li role="status">{t(copy + 'processing')}</li>}
      {session && !session.messages.length && !diagnosisProgress && !phase && <li className="skopt-empty">{t('optimization.workspace.start')}</li>}
      {session?.messages.map(message => <CopilotMessage key={message.id} role={message.role} visibleAgentLabel={copilotLabel} content={message.content}>
        {message.verification && <DraftVerification verification={message.verification} />}
      </CopilotMessage>)}
      {phase && <CopilotMessage role="agent" visibleAgentLabel={copilotLabel} content={streamText || t(copy + 'processing')} streaming />}
      {latestDraft && <li>
        <button type="button" className="skopt-draft" onClick={() => showDraft(latestDraft.draftNumber)}>
          <FileDiff /><strong>{t(copy + 'draft')}{latestDraft.draftNumber}</strong>
          <span>{t('optimization.workspace.changes')}<ArrowRight size={14} /></span>
        </button>
      </li>}
      {candidateAction && <li>{candidateAction}</li>}
      {unsavedDraft?.sessionId === id && !pending && <li><Button size="sm" variant="outline" onClick={() => setPanel('history')}>{t(copy + 'retrySavingDraft')}</Button></li>}
      {(failure || publication || stoppedSessionId === id) && <li>{notices}</li>}
    </ol>
    {snapshot && session && <p className="border-t border-border p-4 text-sm text-foreground-muted">{t('optimization.workspace.snapshotHint')}</p>}
    {!snapshot && session && !diagnosisSource && <form className="skopt-composer" onSubmit={event => {
      event.preventDefault();
      followOutput.current = true;
      send(feedback);
    }}>
      <textarea rows={2} ref={editor} required value={feedback} disabled={busy} maxLength={skillOptimizationFeedbackLimit}
        aria-label={t(copy + 'optimizationInstructions')} placeholder={t(repair ? 'optimization.workspace.continue' : 'optimization.workspace.placeholder')} onChange={event => setFeedback(event.target.value)} />
      <div>
        <button type="button" disabled={!points.length || busy} onClick={() => setPanel('quote')}><AtSign size={14} />{t('optimization.workspace.quote')}</button>
        {phase === 'running' ? <Button type="button" size="sm" variant="outline" onClick={stopOptimization}>
          <Square size={14} />{t(copy + 'stopOptimization')}
        </Button> : <Button type="submit" size="icon" className="size-8" disabled={busy || !feedback.trim() || (repair && !latestDraft)}
          title={t(copy + 'submitOptimization')} aria-label={t(copy + 'submitOptimization')}><ArrowUp size={17} /></Button>}
      </div>
    </form>}
    <Dialog open={!!panel} onOpenChange={open => { if (!open) setPanel(undefined); }}>
      <DialogContent className="min-w-0 overflow-x-hidden overscroll-contain [overflow-wrap:anywhere]">
        <DialogTitle className="pr-6">{title}</DialogTitle>
        {failure && <p role="alert" className="text-sm text-error">{errorMessage(failure.error)}</p>}
        {panel === 'plan' && planPanel}
        {panel === 'history' && draftPanel}
        {panel === 'quote' && points.map(point => <button key={point.id} type="button" className="flex items-start gap-2 rounded-md p-2 text-left text-sm hover:bg-primary-subtle"
          onClick={() => quote?.(point)}><AtSign className="mt-1 size-4 shrink-0 text-primary" />{point.summary}</button>)}
        {panel === 'settings' && session && <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          const name = String(new FormData(event.currentTarget).get('title') ?? '').trim();
          if (name && name !== session.title) void run(async signal => {
            await api.rename(projectId, id, name, signal);
            if (!signal.aborted) setPanel(undefined);
          });
        }}>
          <label className="block text-sm">{t('optimization.skillGenerator.sessionName')}
            <Input name="title" defaultValue={session.title} required maxLength={120} disabled={busy} />
          </label>
          <div className="flex flex-wrap justify-between gap-2">
            {!diagnosisSource && <Button size="sm" variant="outline" className="text-error" type="button" disabled={busy} onClick={() => {
              if (!window.confirm(t(copy + 'deleteThisOptimizationSessionAndItsDrafts'))) return;
              void run(async signal => {
                await api.remove(projectId, id, signal);
                if (!signal.aborted) selectSession('');
              });
            }}>{t('optimization.skillGenerator.deleteSession')}</Button>}
            <Button type="submit" size="sm" disabled={busy}>{t('optimization.skillGenerator.saveName')}</Button>
          </div>
        </form>}
      </DialogContent>
    </Dialog>
  </>;
  return render({ actions, conversation, session, draft, selectDraft, quote, issues });
}

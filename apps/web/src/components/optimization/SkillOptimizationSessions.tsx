'use client';

import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { CheckCircle2, FileSearch, Loader2, Send, Square } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { copilotTranscriptClass, CopilotMessage, CopilotPhaseLabel } from '@/components/skill-workbench/CopilotTranscript';
import { createSkillWorkflowApi } from '@/lib/api/skill-workflows';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/evaluation/InsightReadState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import { DraftVerification } from './DraftVerification';
import {
  createSkillOptimizationSessionApi, skillOptimizationFeedbackLimit, type OptimizationDraft, type OptimizationDraftVerification, type OptimizationIteration, type OptimizationPlan, type OptimizationSession, type OptimizationPlanItem, type PlanItemUpdate,
} from '@/lib/api/skill-optimization-session';

const api = createSkillOptimizationSessionApi();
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

function PlanItemEditor({ item, locked, update }: {
  item: OptimizationPlanItem; locked: boolean; update: (input: PlanItemUpdate) => void;
}) {
  const { t } = useI18n();
  return <li className="space-y-2 rounded-md border border-border p-3 text-sm">
    <p className="font-medium">{item.rank}. {item.title} · {itemLabels(t)[item.status]}</p>
    {item.targetFile && <p className="break-all text-xs text-foreground-muted">{item.targetFile}</p>}
    {item.rationale && <p className="whitespace-pre-wrap text-foreground-muted">{item.rationale}</p>}
    {item.conflictNote && <p className="whitespace-pre-wrap">{item.conflictNote}</p>}
    {item.status !== 'applied' && <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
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

export function SkillOptimizationSessions({ projectId, name, version, initialSessionId, backToWorkbench, onResolved, onDraftsChanged, onOpenDraft, embedded = false, quickActions, startRequest, onStartConsumed, generatorSessionId, workbenchHistory }: {
  projectId: string;
  name: string;
  version: number;
  initialSessionId?: string;
  backToWorkbench?: string;
  onResolved?: () => void;
  onDraftsChanged?: (id: string, drafts?: OptimizationIteration[]) => void;
  onOpenDraft?: (sessionId: string, draftNumber: number, trigger: HTMLButtonElement) => void;
  embedded?: boolean;
  quickActions?: (submit: () => void, busy: boolean) => ReactNode;
  startRequest?: OptimizationStartRequest;
  onStartConsumed?: () => void;
  generatorSessionId?: string;
  workbenchHistory?: ReactNode;
}) {
  const { t } = useI18n();
  const [selectedId, select] = useState(initialSessionId ?? '');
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
  const [publication, setPublication] = useState<{ name: string; version: number }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const listed = useInsightRead(useCallback((signal: AbortSignal) => api.list(projectId, name, version, signal),
    [projectId, name, version, revision]), !embedded);
  const id = selectedId || listed?.data?.sessions[0]?.id || '';
  const loaded = useInsightRead(useCallback((signal: AbortSignal) => api.detail(projectId, id, signal), [projectId, id, revision]), !!id);
  const retryableRead = loaded && !loaded.data && (!(loaded.error instanceof ApiRequestError) || loaded.error.details.retryable);
  const loadedSession = loaded?.data?.session ?? (embedded && (!loaded || retryableRead) ? lastSession : undefined);
  const session = loadedSession?.skillName === name && loadedSession.baseVersion === version && loadedSession.id === id
    ? loadedSession : undefined;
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
  }, [generationMessages, pending, session?.messages, session?.iterations, visibleExchange, streamText, submittedPlan]);
  useEffect(() => { onDraftsChanged?.(id, session?.iterations); }, [id, onDraftsChanged, session]);
  const planScope = JSON.stringify([projectId, id, name, version]);
  const readPlan = useCallback(async (signal: AbortSignal) => {
    const result = await api.getPlan(projectId, id, signal);
    if (!signal.aborted) setLastPlan({ scope: planScope, value: result.plan });
    return result;
  }, [projectId, id, planScope, planRevision]);
  const planState = useInsightRead(readPlan, !!session, planScope);
  const planError = planState?.error;
  const canRetryPlan = planError !== undefined && (!(planError instanceof ApiRequestError) || planError.details.retryable);
  const plan = planState?.data ? planState.data.plan :
    (!planState || canRetryPlan) && lastPlan?.scope === planScope ? lastPlan.value : undefined;
  const planReady = Boolean(planState?.data && !planState.retained);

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

  function send(text: string, options?: { planId?: string; usePlanIfBlank?: boolean }) {
    const userFeedback = text.trim();
    if (!session || (!options?.planId && !userFeedback && !options?.usePlanIfBlank)) return;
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
        const draft = await api.chat(projectId, {
          threadId: id, skillName: name, baseVersion: version, userFeedback, ...(planId && { planId }),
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
          setUnsavedDraft({ sessionId: id, draft });
          await saveDraft(id, draft, signal);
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

  const notices = <>
    {failure && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    {stoppedSessionId === id && <p role="status" className="text-xs text-foreground-muted">{t('optimization.skillOptimizationSessions.requestStopped')}</p>}
    {publication && <p role="status" className="text-sm">{t('optimization.skillOptimizationSessions.adoptedAndActivated') + ' '}<Link className="text-primary hover:underline"
      href={`/skill-detail?${new URLSearchParams({ name: publication.name, version: String(publication.version) })}`}>v{publication.version}</Link>。</p>}
  </>;
  const planPanel = session && (
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!embedded && <h3 className="font-medium">{t('optimization.skillOptimizationSessions.optimizationPlan')}</h3>}
          <Button size="sm" variant="outline" disabled={busy || !planReady || plan?.status === 'running'} onClick={() => void run(async signal => {
            await api.createPlan(projectId, id, name, version, signal);
          }, true)}>{t('optimization.skillOptimizationSessions.consolidateOptimizationPoints')}</Button>
        </div>
        {(!plan || planError !== undefined) && <InsightReadState state={planState} loading={t('optimization.skillOptimizationSessions.loadingPlan')} />}
        {canRetryPlan && <Button type="button" size="sm" variant="outline" disabled={pending}
          onClick={() => refreshPlan(value => value + 1)}>{t('optimization.skillOptimizationSessions.retryPlanRead')}</Button>}
        {planReady && !plan && <p className="text-sm text-foreground-muted">{t('optimization.skillOptimizationSessions.noPlanToRun')}</p>}
        {plan && <>
          <p className="text-sm text-foreground-muted" role="status">{planLabels(t)[plan.status]}</p>
          {!submittedPlan && (plan.status === 'draft' || plan.status === 'confirmed') && <OptimizationPlanOverview plan={plan} />}
          {plan.error && <p role="alert" className="text-sm text-error">
            {plan.error.message} · {plan.error.code}{' ' + t('optimization.skillCandidateRecords.errorId') + ' '}{plan.error.error_id}{' ' + t('optimization.skillCandidateRecords.requestId') + ' '}{plan.error.request_id}
          </p>}
          {!!plan.items.length && <ul className="space-y-2">{plan.items.map(item => (
            <PlanItemEditor item={item} key={JSON.stringify([item.id, item.route, item.status])}
              locked={busy || !planReady || plan.status === 'applied' || plan.status === 'running'} update={input => void run(async signal => {
                await api.updatePlanItem(projectId, item.id, input, signal);
              }, true)} />
          ))}</ul>}
          {isExecutablePlan(plan) && <Button size="sm" disabled={busy || !planReady}
            onClick={() => send(feedback, { planId: plan.id })}>{t('optimization.skillOptimizationSessions.executeThisPlan')}</Button>}
        </>}
      </section>
  );
  const draftPanel = session && (
      <section className="space-y-2">
        <h3 className="font-medium">{t('optimization.skillOptimizationSessions.draftHistory')}</h3>
        {unsavedDraft?.sessionId === id && <div className="space-y-2 rounded border border-border p-2 text-sm">
          <DraftPreview draft={unsavedDraft.draft} />
          <Button size="sm" variant="outline" disabled={busy} onClick={() =>
            void run(signal => saveDraft(id, unsavedDraft.draft, signal), true)}>{t('optimization.skillOptimizationSessions.retrySavingDraft')}</Button>
        </div>}
        {!session.iterations.length && <p className="text-sm text-foreground-muted">{t('optimization.skillOptimizationSessions.thisSessionHasNoSavedDrafts')}</p>}
        {!!session.iterations.length && <ul className="space-y-2">{session.iterations.map(draft => (
          <li key={draft.draftNumber} className="space-y-2 rounded border border-border p-2 text-sm">
            <p className="font-medium">{t('optimization.skillOptimizationSessions.draft')}{draft.draftNumber}</p>
            <DraftPreview draft={draft} />
            {onOpenDraft && <Button size="sm" variant="outline" onClick={event => onOpenDraft(id, draft.draftNumber, event.currentTarget)}>
              <FileSearch className="size-3.5" aria-hidden />{t('optimization.skillOptimizationSessions.viewOptimizationReport')}
            </Button>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => {
              if (!window.confirm(t('optimization.skillOptimizationSessions.adoptDraftAsANewActiveVersionThe', { draftNumber: draft.draftNumber }))) return;
              void run(async signal => {
                const saved = await api.applyDraft(projectId, id, draft.draftNumber, signal);
                if (!signal.aborted) setPublication({ name: saved.skill.name, version: saved.version.version });
              }, true);
            }}>{t('optimization.skillOptimizationSessions.adoptDraft')}</Button>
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
      {session && <li>
        <details className="rounded-lg border border-border bg-card p-3 text-xs">
          <summary className="cursor-pointer font-medium">{t('optimization.skillOptimizationSessions.optimizationPlan')}</summary>
          <div className="mt-2">{planPanel}</div>
        </details>
      </li>}
      {session?.messages.map(message => <CopilotMessage key={'optimization-' + message.id} role={message.role} content={message.content}>
        {message.verification && <DraftVerification verification={message.verification} />}
      </CopilotMessage>)}
      {visibleExchange?.request && <CopilotMessage role="user" content={visibleExchange.request} />}
      {submittedPlan?.sessionId === id && <li><OptimizationPlanOverview plan={submittedPlan.plan} /></li>}
      {visibleExchange?.reply !== undefined ? <CopilotMessage role="agent" content={visibleExchange.reply}>
        {visibleExchange.verification && <DraftVerification verification={visibleExchange.verification} />}
      </CopilotMessage>
        : (streamText || pending) && <CopilotMessage role="agent" content={streamText} streaming={pending} />}
      {awaitingHistory && !pending && loaded && <li>
        <Button size="sm" variant="outline" onClick={() => refresh(value => value + 1)}>
          {t('optimization.skillOptimizationSessions.reloadConversation')}
        </Button>
      </li>}
      {(failure || publication || stoppedSessionId === id) && <li>{notices}</li>}
      {session && (unsavedDraft || session.iterations.length > 0) && <li>{draftPanel}</li>}
    </ol>
    {session && <div className="shrink-0">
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

  return <section className="min-w-0 space-y-3 rounded-md border border-border p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{t('optimization.skillOptimizationSessions.optimizationSession')}</h2>
      {!embedded && <div className="flex gap-2">
        {backToWorkbench && <Button size="sm" variant="outline" asChild>
          <Link href={`/skill-workbench?${new URLSearchParams({ sessionId: backToWorkbench })}`}>{t('optimization.skillGenerator.backToWorkbench')}</Link>
        </Button>}
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void run(async signal => {
          const created = await api.create(projectId, name, version, signal);
          if (!signal.aborted) { select(created.session.id); setStreamText(''); setFeedback(''); }
        })}>{t('optimization.skillOptimizationSessions.newOptimizationSession')}</Button>
      </div>}
    </div>
    {!embedded && <InsightReadState state={listed} loading={t('optimization.skillOptimizationSessions.loadingOptimizationSessions')} />}
    {notices}
    {id && !embedded && <label className="grid gap-1 text-sm">{t('optimization.skillOptimizationSessions.session')}<select value={id} className={insightSelectClass} disabled={pending} onChange={event => {
        select(event.target.value); setFeedback(''); setStreamText(''); setFailure(undefined);
      }}>
        {!listed?.data?.sessions.some(item => item.id === id) && <option value={id}>{session?.title || t('optimization.skillGenerator.currentSession')}</option>}
        {listed?.data?.sessions.map(item => <option value={item.id} key={item.id}>{item.title || t('optimization.skillOptimizationSessions.untitledSession')}</option>)}
      </select>
    </label>}
    {id && <InsightReadState state={loaded} loading={t('optimization.skillGenerator.loadingSessionContent')} />}
    {loaded?.data && !session && <p role="alert" className="text-sm text-error">{t('optimization.skillOptimizationSessions.thisSessionBelongsToADifferentSkillVersion')}</p>}
    {session && <>
      {!embedded && <form key={session.id + ':' + session.title} className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        const title = String(new FormData(event.currentTarget).get('title') ?? '').trim();
        if (title && title !== session.title) void run(async signal => { await api.rename(projectId, id, title, signal); });
      }}>
        <label className="grid min-w-0 flex-1 gap-1 text-sm">{t('optimization.skillGenerator.sessionName')}<Input name="title" defaultValue={session.title} required maxLength={120} disabled={pending} />
        </label>
        <Button variant="outline" size="sm" type="submit" disabled={pending}>{t('optimization.skillGenerator.saveName')}</Button>
        <Button variant="outline" size="sm" type="button" disabled={pending} onClick={() => {
          if (!window.confirm(t('optimization.skillOptimizationSessions.deleteThisOptimizationSessionAndItsDrafts'))) return;
          void run(async signal => {
            await api.remove(projectId, id, signal);
            if (!signal.aborted) { select(''); setFeedback(''); setStreamText(''); }
          });
        }}>{t('optimization.skillGenerator.deleteSession')}</Button>
      </form>}
      {planPanel}
      <section className="space-y-2">
        <h3 className="font-medium">{t('optimization.skillOptimizationSessions.optimizationConversation')}</h3>
        {!!session.messages.length && <ol className="space-y-2">{session.messages.map(message => (
          <li className="whitespace-pre-wrap break-words rounded border border-border p-2 text-sm" key={message.id}>
            <p className="mb-1 font-medium">{message.role === 'user' ? t('optimization.skillGenerator.you') : t('optimization.skillOptimizationSessions.optimizationAssistant')}</p>{message.content}
            {message.verification && <DraftVerification verification={message.verification} />}
          </li>
        ))}</ol>}
        {streamText && <p className="whitespace-pre-wrap break-words rounded border border-border p-2 text-sm">{streamText}</p>}
        {quickActions?.(() => send(feedback, { usePlanIfBlank: true }), pending)}
        <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          send(feedback, { usePlanIfBlank: embedded });
        }}>
          <label className="grid gap-1 text-sm">{t('optimization.skillOptimizationSessions.optimizationInstructions')}<textarea className="min-h-20 rounded-md border border-input bg-background p-2" value={feedback}
              disabled={pending && !phase} required={!embedded} maxLength={skillOptimizationFeedbackLimit} onChange={event => setFeedback(event.target.value)} />
          </label>
          {phase === 'running' ? <Button type="button" size="sm" variant="outline" onClick={stopOptimization}>
            <Square className="size-3.5" aria-hidden />{t('optimization.skillOptimizationSessions.stopOptimization')}
          </Button> : <Button type="submit" size="sm" disabled={pending || (!embedded && !feedback.trim())}>{pending ? t('optimization.skillOptimizationSessions.processing') : t('optimization.skillOptimizationSessions.submitOptimization')}</Button>}
        </form>
      </section>
      {draftPanel}
    </>}
  </section>;
}

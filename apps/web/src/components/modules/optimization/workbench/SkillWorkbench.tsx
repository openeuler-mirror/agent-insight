'use client';

import { createDiagnosisClient } from '@/lib/api/modules/diagnosis/diagnosis';
import { isTeamDiagnosis } from '@/lib/modules/diagnosis/team-optimization';
import type { SkillCandidate } from '@/lib/api/modules/optimization/skill-candidates';

import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, ChevronRight, Clock3, FileUp, FlaskConical, FolderSearch, History, Loader2, MessageSquareText, Plus, Sparkles, WandSparkles } from 'lucide-react';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { cn } from '@/lib/shared/utils';
import { CopilotLayout } from './CopilotLayout';
import { SkillDetailWorkspace } from './SkillDetailWorkspace';
import { CopilotMessage } from '../CopilotTranscript';
import { WorkbenchAssetPicker } from './WorkbenchAssetPicker';
import { SkillDirectoryUpload } from '@/components/modules/optimization/library/SkillLibraryActions';
import { SkillGenerator } from '@/components/modules/optimization/SkillGenerator';
import { SkillOptimizationSessions, type OptimizationStartRequest } from '@/components/modules/optimization/SkillOptimizationSessions';
import { SkillCandidateRecords, type CandidateRequest, type WorkbenchDraftHistory } from '@/components/modules/optimization/SkillCandidateRecords';
import { Button } from '@/components/shared/ui/button';
import { diffSkillLines } from '../../../../lib/modules/optimization/skill-version-line-diff';
import { createSkillWorkbenchClient, type WorkbenchTask, type WorkbenchSession, type WorkbenchSessionSummary, type WorkbenchView } from '@/lib/api/modules/optimization/skill-workbench';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { skillOptimizationFeedbackLimit, type OptimizationDraftVerification, type OptimizationIteration } from '@/lib/api/modules/optimization/skill-optimization-session';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { WorkbenchStaticQuality } from './WorkbenchStaticQuality';
import { WorkbenchExperiments } from './WorkbenchExperiments';
import { WorkbenchDraftReport } from './WorkbenchDraftReport';
import { useInsightRead } from '@/components/shared/feedback/InsightReadState';

const api = createSkillWorkbenchClient();
const library = createSkillLibraryClient();
const assetSelectClass = 'h-8 min-w-0 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary disabled:opacity-50';
type Result<T> = { value: T } | { error: unknown };
type ConversationView = { mode: 'generation' | 'optimization'; id: string };
const views = (t: Translate): [WorkbenchView, string][] => ([['detail', t('skillWorkbench.copilot.detail')], ['evaluation', t('skillWorkbench.copilot.evaluation')], ['experiment', t('skillWorkbench.copilot.experiment')], ['optimization', t('skillWorkbench.copilot.optimization')]]);

function useWorkbenchAction() {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function run(operation: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFailure(undefined);
    try {
      await operation(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setFailure({ error });
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return { run, pending, failure };
}

function RepairStatus({ task, session, draft, onCancel, onRetry, onCompare, onRetest, pending }: {
  task: WorkbenchTask; session: WorkbenchSession; draft?: OptimizationIteration;
  onCancel: () => void; onRetry: () => void; onCompare: () => void; onRetest: () => void; pending: boolean;
}) {
  const { t } = useI18n();
  const p = task.repairProgress;
  const active = ['pending', 'running'].includes(task.status);
  const failed = task.status === 'failed';
  const cancelled = task.status === 'cancelled';
  const copy = 'skillWorkbench.repair.';
  const label = active ? !p ? 'starting' : p.stage === 'checking' ? 'checking' : p.recovery ? 'recovering' : 'editing'
    : cancelled ? 'cancelled' : failed ? task.errorCode === 'MODEL_COMPLETION_TRUNCATED' ? 'truncated'
    : task.errorCode === 'MODEL_CONFIGURATION_CHANGED' || task.errorCode === 'WORKBENCH_QUALITY_CONFLICT' ? 'changed' : 'failed' : 'ready';
  const count = (value?: number) => value === undefined ? t(copy + 'unknown') : value.toLocaleString();
  return <section className="min-w-0 space-y-2 rounded-xl border border-border bg-background p-3 text-xs leading-5">
    <div role={failed ? 'alert' : 'status'} className={cn('flex items-start gap-2 font-medium', failed && 'text-error')}>
      {active ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-primary" aria-hidden /> :
        !failed && !cancelled && <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />}
      {t(copy + label)}
    </div>
    {p && active && <p className="text-foreground-secondary">
      {t(copy + 'progress', { attempt: p.attempt, current: p.batch, total: p.batches })}
    </p>}
    {!active && !failed && !cancelled && p && <div className="space-y-1">
      <p>{t(copy + 'summary', { count: p.issueCount, files: p.changedFiles ?? 0 })}</p>
      {draft && Object.entries(draft.files).map(([path, content]) => {
        if (session.files[path] === content) return null;
        const stats = diffSkillLines(session.files[path] ?? '', content);
        return <div className="flex gap-2 font-mono" key={path}><span className="min-w-0 flex-1 truncate" title={path}>{path}</span>
          {stats && <><span className="text-success">+{stats.added}</span><span className="text-error">−{stats.removed}</span></>}
        </div>;
      })}
    </div>}
    {(failed || !!p?.calls.length) && <details className="text-foreground-secondary">
      <summary className="cursor-pointer">{t(copy + 'details')}</summary>
      <div className="max-h-48 space-y-2 overflow-y-auto break-words pt-1 [overflow-wrap:anywhere]">
        {p?.calls.map((call, i) => <div key={i} className="border-t border-border pt-1 tabular-nums">
          <p className="font-medium">{i + 1} · {call.model} · {call.finishReason ?? t(copy + call.result)}</p>
          <p>{call.maxOutputTokens === undefined
            ? t(copy + 'providerLimit', { ms: count(call.durationMs) })
            : t(copy + 'limit', { limit: count(call.maxOutputTokens), ms: count(call.durationMs) })}</p>
          <p>{t(copy + 'tokens', { input: count(call.inputTokens), output: count(call.outputTokens),
            reasoning: count(call.reasoningTokens), total: count(call.totalTokens) })}</p>
        </div>)}
        {task.errorCode && <p>{task.errorCode} · {task.errorId}</p>}
      </div>
    </details>}
    <div className="flex flex-wrap items-center gap-2">
      {active && <Button size="sm" variant="outline" onClick={onCancel} disabled={pending}>{t(copy + 'cancel')}</Button>}
      {(failed || cancelled) && task.targetRef && label !== 'changed' &&
        <Button size="sm" variant="outline" disabled={pending} onClick={onRetry}>{t(copy + 'retry')}</Button>}
      {failed && <Link className="text-primary hover:underline" href="/modelconfig/registry">{t('nav.modelRegistry')}</Link>}
      {!active && !failed && !cancelled && <>
        {draft && <Button size="sm" variant="outline" onClick={onCompare}>{t(copy + 'compare')}</Button>}
        <Button size="sm" variant="outline" onClick={onRetest}>{t(copy + 'candidate')}</Button>
      </>}
    </div>
  </section>;
}

function ErrorDetails({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="space-y-2 rounded-md border border-border p-3">
      <p className="break-words text-sm text-error">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link>}
    </div>
  );
}

function StarterButton({ icon: Icon, label, disabled, onClick }: {
  icon: typeof Sparkles; label: string; disabled: boolean; onClick: () => void;
}) {
  return <button type="button" disabled={disabled} onClick={onClick}
    className="flex w-full items-center gap-3 rounded-lg border border-border bg-card px-3 py-3 text-left hover:border-primary hover:bg-primary-subtle disabled:cursor-not-allowed disabled:opacity-60">
    <span className="flex size-8 items-center justify-center rounded-md bg-primary-subtle text-primary"><Icon className="size-4" aria-hidden /></span>
    <span className="flex-1 text-xs font-medium text-foreground">{label}</span>
    <ChevronRight className="size-4 text-foreground-muted" aria-hidden />
  </button>;
}

function SessionActions({ projectId, session, onChanged, openGeneration }: {
  projectId: string;
  session: WorkbenchSession;
  onChanged: (session: WorkbenchSession) => void;
  openGeneration: (id: string) => void;
}) {
  const { t } = useI18n();
  const { run, pending, failure } = useWorkbenchAction();
  const locked = pending || session.stage === 'busy';
  const { skillName, generatorSessionId, optSessionId } = session;
  const runningOptimization = session.tasks.find(task =>
    task.type === 'optimization' && (task.status === 'running' || task.status === 'pending'));

  function startGeneration() {
    return run(async signal => {
      if (generatorSessionId) {
        const generator = await api.getGeneration(projectId, session.id, signal);
        if (!signal.aborted) openGeneration(generator);
        return;
      }
      const next = await api.beginGeneration(projectId, session.id, signal);
      if (!signal.aborted) {
        onChanged({ ...next.session, generatorSessionId: next.generatorSessionId });
        openGeneration(next.generatorSessionId);
      }
    });
  }

  return <>
    {!skillName && <div className="space-y-2">
      <StarterButton icon={WandSparkles} disabled={locked} onClick={() => void startGeneration()}
        label={generatorSessionId ? t('skillWorkbench.skillWorkbench.resumeGeneration') : t('skillWorkbench.copilot.generateSkill')} />
      <SkillDirectoryUpload label={t('skillWorkbench.copilot.uploadExistingSkill')} disabled={locked}
        renderTrigger={open => <StarterButton icon={FileUp} disabled={locked} onClick={open} label={t('skillWorkbench.copilot.uploadExistingSkill')} />}
        submit={files => void run(async signal => {
          const next = await api.upload(projectId, session.id, files, signal);
          if (!signal.aborted) onChanged(next);
        })} />
      <WorkbenchAssetPicker projectId={projectId} disabled={locked} selectionError={failure} purpose="bind"
        renderTrigger={open => <StarterButton icon={FolderSearch} disabled={locked} onClick={open} label={t('optimization.parity.assetPickerTitle')} />}
        onChoose={(item, onChosen) => void run(async signal => {
          const next = await api.bind(projectId, session.id, item.name, item.version, signal);
          if (signal.aborted) return;
          onChanged(next);
          onChosen();
        })} />
    </div>}
    {(generatorSessionId || optSessionId || runningOptimization) && <div className="flex flex-wrap gap-2">
      {generatorSessionId && skillName && <Button size="sm" variant="outline" disabled={locked} onClick={() => void startGeneration()}>
        {t('skillWorkbench.skillWorkbench.resumeGeneration')}
      </Button>}
      {generatorSessionId && <Button size="sm" variant="outline" disabled={locked} onClick={() => void run(async signal => {
        const next = await api.syncGeneration(projectId, session.id, signal);
        if (!signal.aborted) onChanged(next);
      })}>{t('skillWorkbench.skillWorkbench.syncGeneratedFiles')}</Button>}
      {skillName && optSessionId && <Button size="sm" variant="outline" disabled={locked} onClick={() => void run(async signal => {
        const next = await api.syncOptimization(projectId, session.id, signal);
        if (!signal.aborted) onChanged(next);
      })}>{t('skillWorkbench.skillWorkbench.syncOptimizationCandidate')}</Button>}
      {runningOptimization && <Button size="sm" variant="outline" disabled={pending} onClick={() => void run(async signal => {
        await api.cancelOptimization(projectId, session.id, runningOptimization.id, signal);
        const next = await api.getSession(projectId, session.id, signal);
        if (!signal.aborted) onChanged(next);
      })}>{t('skillWorkbench.skillWorkbench.stopCurrentOptimization')}</Button>}
    </div>}
    {pending && <p role="status" className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.updatingSession')}</p>}
    {failure && <ErrorDetails error={failure.error} />}
  </>;
}

function CopilotSessionContext({ session }: { session?: WorkbenchSessionSummary }) {
  const { t } = useI18n();
  const title = session?.skillName
    ? `${session.skillName} · v${session.workVersion ?? 0}`
    : session?.title || t('skillWorkbench.copilot.noSession');
  const subtitle = session
    ? session.skillName
      ? t('skillWorkbench.copilot.workingVersion', { version: session.workVersion ?? 0 })
      : t('skillWorkbench.copilot.noWorkingVersion')
    : t('skillWorkbench.copilot.startNewConversation');

  return <div className="flex shrink-0 items-center gap-3 rounded-lg border border-border bg-background-secondary px-3 py-2.5">
    <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary-subtle text-primary">◇</span>
    <span className="min-w-0">
      <b className="block truncate text-xs text-foreground">{title}</b>
      <small className="text-[11px] text-foreground-muted">{subtitle}</small>
    </span>
  </div>;
}

function SessionDetail({ projectId, id, initialSession, onChanged, copilotHeader, copilotHistory }: {
  projectId: string; id: string; initialSession?: WorkbenchSession;
  onChanged: () => void; copilotHeader: ReactNode; copilotHistory: ReactNode;
}) {
  const { t } = useI18n();
  const initiallyLoaded = useRef(Boolean(initialSession));
  const [result, setResult] = useState<Result<WorkbenchSession> | undefined>(() => initialSession ? { value: initialSession } : undefined);
  const [revision, refresh] = useState(0);
  const [conversationChoice, setConversationChoice] = useState<ConversationView | null>();
  const [generating, setGenerating] = useState(false);
  const sessionRead = useRef<AbortController>(undefined);
  const generationAction = useWorkbenchAction();
  const optimizationAction = useWorkbenchAction();
  const [optimizationStart, setOptimizationStart] = useState<OptimizationStartRequest>();
  const [optimizationDrafts, setOptimizationDrafts] = useState<{
    sessionId: string; drafts?: OptimizationIteration[]; completed?: boolean; verification?: OptimizationDraftVerification; candidateId?: string;
  }>();
  const [requestedCandidate, requestCandidate] = useState<CandidateRequest>();
  const [existingCandidate, setExistingCandidate] = useState<SkillCandidate>();
  const [selectedDraft, selectDraft] = useState<{ sessionId: string; draftNumber: number }>();
  const draftTrigger = useRef<HTMLButtonElement>(null);
  const shownDraft = useRef('');
  const readDrafts = useCallback((sessionId: string, drafts?: OptimizationIteration[], showLatest?: boolean, verification?: OptimizationDraftVerification, candidateId?: string) => {
    setOptimizationDrafts({ sessionId, drafts, completed: showLatest, verification, candidateId });
    const draft = showLatest && drafts?.at(-1);
    if (!draft) return;
    const key = sessionId + ':' + draft.draftNumber;
    if (shownDraft.current === key) return;
    shownDraft.current = key;
    selectDraft({ sessionId, draftNumber: draft.draftNumber });
  }, []);
  const reload = useCallback(() => refresh(value => value + 1), []);
  useEffect(() => {
    if (revision === 0 && initiallyLoaded.current) return;
    const controller = new AbortController();
    sessionRead.current = controller;
    api.getSession(projectId, id, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, id, revision]);

  const current = result && 'value' in result ? result.value : undefined;
  const repair = current?.optSessionId ? current.tasks.find(task =>
    task.type === 'optimization' && task.targetRef && task.resultId === current.optSessionId) : undefined;
  const repairing = repair?.status === 'running' || repair?.status === 'pending';
  useEffect(() => {
    if (!repairing) return;
    const timer = window.setTimeout(reload, 2500);
    return () => window.clearTimeout(timer);
  }, [repairing, repair, reload]);

  function replaceSession(value: WorkbenchSession) {
    sessionRead.current?.abort();
    setResult({ value });
    onChanged();
  }

  function syncGeneratedFiles() {
    return generationAction.run(async signal => {
      const value = await api.syncGeneration(projectId, id, signal);
      if (!signal.aborted) replaceSession(value);
    });
  }

  if (!result || 'error' in result) return <CopilotLayout header={copilotHeader} history={copilotHistory} conversation={<div className="p-4">
    {!result ? <p role="status" className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.loadingWorkbenchSession')}</p> :
      <ErrorDetails error={result.error} />}
  </div>} workspace={<WorkbenchEmpty />} />;
  const session = result.value;
  const { skillName, workVersion, source, generatorSessionId, optSessionId } = session;
  const contextKey = JSON.stringify([session.id, source, skillName, workVersion]);
  const generation: ConversationView | undefined = generatorSessionId
    ? { mode: 'generation', id: generatorSessionId } : undefined;
  const optimization: ConversationView | undefined = skillName && workVersion !== null && optSessionId
    ? { mode: 'optimization', id: optSessionId } : undefined;
  const chosenBinding = conversationChoice?.mode === 'generation' ? generation : optimization;
  const conversationView = conversationChoice === null ? undefined :
    chosenBinding && chosenBinding.id === conversationChoice?.id ? chosenBinding : optimization ?? generation;

  const sessionHistory = session.messages.length > 0 && <ol className="space-y-3" aria-label={t('skillWorkbench.skillWorkbench.messageHistory')}>
    {session.messages.map(message => <CopilotMessage key={message.id} role={message.role} content={message.content} />)}
  </ol>;

  const generationBusy = generating || generationAction.pending || session.tasks.some(
    task => task.type === 'generation' && (task.status === 'pending' || task.status === 'running'),
  );
  const optimizationBusy = optimizationAction.pending || session.tasks.some(
    task => task.type === 'optimization' && (task.status === 'pending' || task.status === 'running'),
  );
  const canOptimize = Boolean(optSessionId) || source === 'management';
  const draftState = optimizationDrafts?.sessionId === optSessionId ? optimizationDrafts : undefined;
  const drafts = draftState?.drafts;
  const currentDraft = selectedDraft && selectedDraft.sessionId === optSessionId
    ? drafts?.find(draft => draft.draftNumber === selectedDraft.draftNumber) : undefined;

  function closeDraftReport() {
    selectDraft(undefined);
    requestAnimationFrame(() => draftTrigger.current?.focus());
  }

  function openOptimization(feedback: string, returnToSession: () => void) {
    return optimizationAction.run(async signal => {
      const text = feedback.trim();
      if (text.length > skillOptimizationFeedbackLimit) {
        throw createUiError('optimization.skillOptimizationSessions.feedbackTooLong', undefined, { limit: skillOptimizationFeedbackLimit });
      }
      const next = optSessionId ? undefined : await api.beginOptimization(projectId, id, signal);
      const sessionId = next?.optSessionId ?? await api.getOptimization(projectId, id, signal);
      if (signal.aborted) return;
      if (next) replaceSession({ ...next.session, optSessionId: sessionId });
      setOptimizationStart({ sessionId, feedback: text });
      setConversationChoice({ mode: 'optimization', id: sessionId });
      returnToSession();
    });
  }

  function renderConversation(openSessionView: (view?: WorkbenchView) => void, viewPending: boolean) {
    const quickActions = (submitOptimization: () => void, busy = false) =>
      skillName && workVersion !== null && !generationBusy && <ConversationQuickActions
        stacked={!conversationView} busy={optimizationBusy || busy}
        disabled={viewPending || optimizationAction.pending} canOptimize={canOptimize}
        onEvaluation={() => openSessionView('evaluation')} onExperiment={() => openSessionView('experiment')}
        onOptimization={submitOptimization} />;
    const optimizeFromCopilot = (feedback: string) => void openOptimization(feedback, () => openSessionView());

    return <div className={cn("flex min-w-0 flex-1 flex-col gap-3 px-4 py-3", conversationView && "min-h-0")}>
      <CopilotSessionContext session={session} />
      {repairing && conversationView?.mode !== 'optimization' && <p role="status" className="flex items-center gap-2 text-xs text-foreground-muted">
        <Loader2 className="size-4 animate-spin" aria-hidden />{t('skillWorkbench.skillWorkbench.generatingRepair')}
      </p>}
      {!skillName && !conversationView && <div className="rounded-lg bg-background-secondary px-3 py-3 text-xs leading-5 text-foreground-secondary">
        <b className="text-foreground">{t('skillWorkbench.copilot.greeting')}</b>
        <br />{t('skillWorkbench.copilot.chooseHowToStart')}
      </div>}
      {conversationView && <div className="flex shrink-0 flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => { setOptimizationStart(undefined); setConversationChoice(null); }}>{t('optimization.skillGenerator.backToWorkbench')}</Button>
        {conversationView.mode === 'generation' && <Button size="sm" variant="outline" disabled={generating || generationAction.pending}
          onClick={() => void syncGeneratedFiles()}>{t(generationAction.pending ? 'skillWorkbench.skillWorkbench.syncingGeneratedFiles'
            : 'skillWorkbench.skillWorkbench.syncGeneratedFiles')}</Button>}
      </div>}
      {generationAction.failure && <ErrorDetails error={generationAction.failure.error} />}
      {optimizationAction.failure && <ErrorDetails error={optimizationAction.failure.error} />}
      {!conversationView && quickActions(() => optimizeFromCopilot(''))}
      {conversationView?.mode === 'generation' && <SkillGenerator key={conversationView.id} embedded projectId={projectId}
        initialSessionId={conversationView.id} workbenchSessionId={id} workbenchHistory={sessionHistory} onCommitted={syncGeneratedFiles}
        onRunningChange={setGenerating} quickActions={(feedback, busy) => quickActions(() => optimizeFromCopilot(feedback), busy)} />}
      {conversationView?.mode === 'optimization' && skillName && workVersion !== null && <SkillOptimizationSessions key={conversationView.id} embedded
        projectId={projectId} name={skillName} version={workVersion} initialSessionId={conversationView.id}
        repairUpdatedAt={repair?.updatedAt}
        repairStatus={repair && repair.resultId === conversationView.id && <RepairStatus
          task={repair} session={session} draft={drafts?.at(-1)} pending={optimizationAction.pending}
          onCancel={() => void optimizationAction.run(async signal => {
            await api.cancelOptimization(projectId, session.id, repair.id, signal);
            if (!signal.aborted) reload();
          })}
          onRetry={() => void optimizationAction.run(async signal => {
            const next = await api.repairStaticQuality(projectId, session.id, repair.targetRef!, crypto.randomUUID(), signal);
            if (!signal.aborted) replaceSession(next.session);
          })}
          onCompare={() => {
            selectDraft({ sessionId: conversationView.id, draftNumber: drafts!.at(-1)!.draftNumber });
            openSessionView('optimization');
          }}
          onRetest={() => { selectDraft(undefined); openSessionView('optimization'); }} />}
        generatorSessionId={generatorSessionId} workbenchHistory={sessionHistory}
        onDraftsChanged={readDrafts} onOpenDraft={(sessionId, draftNumber, trigger) => {
          draftTrigger.current = trigger;
          selectDraft({ sessionId, draftNumber });
          openSessionView('optimization');
        }}
        existingCandidate={existingCandidate}
        onOpenCandidate={(candidateId, publishTrigger) => {
          selectDraft(undefined);
          requestCandidate({ id: candidateId, publishTrigger });
          openSessionView('optimization');
        }}
        onResolved={reload} startRequest={optimizationStart} onStartConsumed={() => setOptimizationStart(undefined)}
        quickActions={(submit, busy) => quickActions(() => { openSessionView(); submit(); }, busy)} />}
      {!conversationView && <SessionActions key={contextKey} projectId={projectId} session={session}
        openGeneration={id => setConversationChoice({ mode: 'generation', id })}
        onChanged={value => {
          replaceSession(value);
          openSessionView();
        }} />}
      {!conversationView && sessionHistory}

    </div>;
  }

  const diagnosisHistory: WorkbenchDraftHistory | undefined = session.diagnosisId && draftState?.completed &&
    optSessionId && skillName && workVersion !== null ? {
      sessionId: optSessionId, entries: drafts ?? [], baselineFiles: session.files, selectedNumber: currentDraft?.draftNumber,
      candidateId: draftState.candidateId, onCandidateMatch: setExistingCandidate,
      select: number => selectDraft(number === undefined ? undefined : { sessionId: optSessionId, draftNumber: number }),
      render: draft => <WorkbenchDraftReport projectId={projectId} name={skillName} version={workVersion} selected={draft}
        drafts={drafts ?? []} baselineFiles={session.files} verification={draftState.verification}
        onSelect={number => selectDraft({ sessionId: optSessionId, draftNumber: number })} onClose={closeDraftReport} />,
    } : undefined;
  const draftReport = !session.diagnosisId && currentDraft && drafts && skillName && workVersion !== null ? <WorkbenchDraftReport
    projectId={projectId} name={skillName} version={workVersion} selected={currentDraft} drafts={drafts}
    onClose={closeDraftReport} onSelect={draftNumber => {
      if (optSessionId) selectDraft({ sessionId: optSessionId, draftNumber });
    }} /> : undefined;
  return <WorkbenchWorkspace projectId={projectId} session={session} generationBusy={generationBusy || optimizationAction.pending}
    draftReport={draftReport} diagnosisHistory={diagnosisHistory} requestedCandidate={requestedCandidate}
    reload={reload} onSessionChanged={replaceSession}
    onViewChanged={activeView => {
      sessionRead.current?.abort();
      setResult(previous => previous && 'value' in previous ? { value: { ...previous.value, activeView } } : previous);
    }}
    renderLayout={(workspace, openSessionView, pending, showingDraftReport) => <CopilotLayout header={copilotHeader} history={copilotHistory}
      conversation={renderConversation(openSessionView, pending)} workspace={workspace} scrollConversation={!conversationView}
      workspaceFocused={showingDraftReport} />} />;
}

function ConversationQuickActions({ stacked, busy, disabled, canOptimize, onEvaluation, onExperiment, onOptimization }: {
  stacked: boolean; busy: boolean; disabled: boolean; canOptimize: boolean;
  onEvaluation: () => void; onExperiment: () => void; onOptimization: () => void;
}) {
  const { t } = useI18n();
  const actions = [
    { key: 'evaluation', label: t('skillWorkbench.copilot.evaluation'), icon: CheckCircle2, onClick: onEvaluation },
    { key: 'experiment', label: t('skillWorkbench.copilot.experiment'), icon: FlaskConical, onClick: onExperiment },
    { key: 'optimization', label: t(busy ? 'optimization.skillCandidateRecords.optimizing' : 'skillWorkbench.copilot.optimize'),
      icon: busy ? Loader2 : WandSparkles, onClick: onOptimization, locked: busy || !canOptimize,
      title: !canOptimize ? t('skillWorkbench.copilot.publishForOptimization') : undefined, loading: busy },
  ];
  return <div className={stacked ? 'space-y-2' : 'mb-2 grid shrink-0 grid-cols-3 gap-2'}
    role="group" aria-label={t('skillWorkbench.copilot.quickActions')}>
    {actions.map(({ key, label, icon: Icon, onClick, locked, title, loading }) => <button key={key}
      type="button" disabled={disabled || locked} onClick={onClick} title={title}
      className={cn('border border-border bg-card text-foreground hover:border-primary hover:bg-primary-subtle disabled:cursor-not-allowed disabled:opacity-60',
        stacked ? 'flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left' :
          'inline-flex h-9 min-w-0 items-center justify-center gap-1 rounded-md px-2 text-[11px] font-medium')}>
      <Icon aria-hidden className={cn('shrink-0 text-primary', stacked ? 'size-4' : 'size-3.5', loading && 'animate-spin')} />
      <span className={stacked ? 'flex-1 text-xs font-medium' : 'truncate'}>{label}</span>
      {stacked && <ChevronRight aria-hidden className="size-4 text-foreground-muted" />}
    </button>)}
  </div>;
}

interface IndependentAsset {
  name: string;
  version: number;
  files: Record<string, string>;
  view: WorkbenchView;
}

function useDraftQualityRevision(files: WorkbenchSession['files'] | undefined) {
  const [snapshot, setSnapshot] = useState({ files, revision: 0 });
  if (files !== snapshot.files) {
    const previous = snapshot.files;
    const unchanged = files && previous && Object.keys(files).length === Object.keys(previous).length &&
      Object.entries(files).every(([path, content]) => previous[path] === content);
    setSnapshot({ files, revision: unchanged ? snapshot.revision : snapshot.revision + 1 });
  }
  return snapshot.revision;
}

function TeamDiagnosisLinks({ projectId, diagnosisId, sessionId }: { projectId: string; diagnosisId: string; sessionId: string }) {
  const { t } = useI18n();
  const [plans, setPlans] = useState<WorkbenchSessionSummary[]>([]);
  const [batch, setBatch] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    createDiagnosisClient().getRun(projectId, diagnosisId, controller.signal).then(run => {
      if (!controller.signal.aborted && isTeamDiagnosis(run)) {
        return api.listSessions(projectId, controller.signal, diagnosisId).then(list => {
          if (controller.signal.aborted) return;
          const linked = list.filter(p => p.diagnosisId === diagnosisId);
          const ids = new Set(new URLSearchParams(window.location.search).getAll('plan'));
          const requested = linked.filter(p => ids.has(p.id));
          const current = requested.length > 1 && requested.some(p => p.id === sessionId);
          setBatch(current ? requested.map(p => p.id) : []);
          setPlans(current ? requested : linked);
        });
      }
    }).catch(() => { /* A missing source does not prevent reading the saved session. */ });
    return () => controller.abort();
  }, [projectId, diagnosisId, sessionId]);
  return <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border px-5 py-2 text-xs text-primary">
    <Link href={'/diagnosis/runs/' + encodeURIComponent(diagnosisId)}>{t('team.sourceDiagnosis')} ↗</Link>
    {!!batch.length && <span className="text-foreground-secondary">{t('team.thisBatch', { count: batch.length })}</span>}
    {plans.length > 1 && <select className="max-w-64 truncate rounded border border-border bg-card px-2 py-1"
      aria-label={t('team.sameDiagnosis')} value={sessionId} onChange={event => {
        const id = event.currentTarget.value;
        const query = new URLSearchParams({ sessionId: id });
        batch.forEach(plan => query.append('plan', plan));
        if (plans.some(p => p.id === id)) window.location.assign('/skill-workbench?' + query);
      }}>
      {plans.map(p => <option key={p.id} value={p.id}>{p.skillName || p.title} · v{p.workVersion} · {p.id.slice(-6)}</option>)}
    </select>}
  </div>;
}

function WorkbenchWorkspace({ projectId, session, draftReport, diagnosisHistory, requestedCandidate, generationBusy = false, reload, onSessionChanged, onViewChanged, renderLayout }: {
  projectId: string;
  session?: WorkbenchSession;
  draftReport?: ReactNode;
  diagnosisHistory?: WorkbenchDraftHistory;
  requestedCandidate?: CandidateRequest;
  generationBusy?: boolean;
  reload?: () => void;
  onSessionChanged?: (session: WorkbenchSession) => void;
  onViewChanged?: (view?: WorkbenchView) => void;
  renderLayout?: (workspace: ReactNode, openSessionView: (view?: WorkbenchView) => void, viewPending: boolean, showingDraftReport: boolean) => ReactNode;
}) {
  const { t } = useI18n();
  const [independent, setIndependent] = useState<IndependentAsset>();
  const [catalogRevision, setCatalogRevision] = useState(0);
  const readCatalog = useCallback((signal: AbortSignal) => library.listCatalog(projectId, signal), [projectId, catalogRevision]);
  const catalog = useInsightRead(readCatalog);
  const viewAction = useWorkbenchAction();
  const sessionAsset = session?.skillName && session.workVersion !== null
    ? { name: session.skillName, version: session.workVersion, files: session.files }
    : undefined;
  const asset = independent ?? sessionAsset;
  const registered = Boolean(independent || session?.source === 'management');
  const draftValue = asset && !registered ? 'draft:' + session?.id : undefined;
  const listedAsset = registered ? catalog?.data?.find(skill => skill.name === asset?.name) : undefined;
  const versions = listedAsset?.versions ?? [];
  const active = independent?.view ?? (sessionAsset ? session?.activeView : undefined) ?? 'detail';
  const showingDraftReport = !independent && active === 'optimization' && Boolean(draftReport);
  const workbenchSessionId = independent ? undefined : session?.id;
  const contextKey = JSON.stringify([workbenchSessionId, asset?.name, asset?.version, registered]);
  const qualityRevision = useDraftQualityRevision(registered ? undefined : sessionAsset?.files);
  const qualityKey = contextKey + ':' + qualityRevision;
  const showingDiagnosisBaseline = !independent && active === 'optimization' && !!session?.diagnosisId && !diagnosisHistory;
  const fileAsset = active === 'detail' || showingDiagnosisBaseline ? asset : undefined;
  const assetLabel = asset ? `${asset.name} · v${asset.version}` : '';
  const sessionLabel = sessionAsset ? `${sessionAsset.name} · v${sessionAsset.version}` : undefined;
  const repairTask = !independent && session?.optSessionId ? session.tasks.find(task =>
    task.type === 'optimization' && task.resultId === session.optSessionId) : undefined;

  function browseAsset(item: { name: string; version: number }, onChosen?: () => void, view: WorkbenchView = 'detail') {
    void viewAction.run(async signal => {
      const version = await library.getVersion(projectId, item.name, item.version, signal, true);
      if (!version.fileContents) throw new Error(t('skillWorkbench.skillWorkbench.couldNotLoadTheFilesForThisVersion'));
      if (signal.aborted) return;
      setIndependent({ ...item, files: version.fileContents, view });
      onChosen?.();
    });
  }

  function openSessionView(view?: WorkbenchView) {
    if (!session) return;
    if (!view || view === (session.activeView ?? 'detail')) {
      setIndependent(undefined);
      return;
    }
    void viewAction.run(async signal => {
      const next = await api.setView(projectId, session.id, view, signal);
      if (!signal.aborted) {
        setIndependent(undefined);
        onViewChanged?.(next.activeView);
      }
    });
  }

  function selectView(view: WorkbenchView) {
    if (view === active) return;
    if (independent) setIndependent({ ...independent, view });
    else openSessionView(view);
  }

  const draftActions = !independent && sessionAsset && session && (session.source === 'uploaded' || session.source === 'generated') && {
    onOpenEvaluation: () => selectView('evaluation'),
    allowPublishWithoutEvaluation: session.source === 'uploaded',
    publishingDisabled: viewAction.pending || generationBusy || session.stage !== 'ready',
    publish: () => {
      const confirmed = session.source === 'uploaded';
      if (confirmed && !window.confirm(t('skillWorkbench.skillWorkbench.publishAndActivateThisDraftAsV', {
        skillName: sessionAsset.name, workVersion: sessionAsset.version,
      }))) return;
      void viewAction.run(async signal => {
        const next = await api.publish(projectId, session.id, confirmed, signal);
        if (!signal.aborted) {
          onSessionChanged?.(next);
          setCatalogRevision(value => value + 1);
        }
      });
    },
  };

  const workspace = <>
    <header className="flex min-h-14 shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-card px-5">
      <div className="flex min-w-0 items-center gap-2 py-2">
        <select aria-label={t('skillWorkbench.copilot.selectSkill')} value={draftValue ?? asset?.name ?? ''}
          disabled={viewAction.pending || !catalog?.data?.length}
          className={cn(assetSelectClass, 'max-w-64 font-medium')}
          onChange={event => {
            const selection = catalog?.data?.find(skill => skill.name === event.target.value);
            const version = selection?.versions.find(item => item.version === selection.activeVersion) ?? selection?.versions[0];
            if (selection && version) browseAsset({ name: selection.name, version: version.version });
          }}>
          {!asset && <option value="" disabled>{t('skillWorkbench.copilot.selectSkill')}</option>}
          {draftValue && <option value={draftValue}>{asset?.name} ({t('skillWorkbench.copilot.unpublished')})</option>}
          {registered && asset && !listedAsset && <option value={asset.name}>{asset.name}</option>}
          {catalog?.data?.map(skill => <option key={skill.name} value={skill.name} disabled={!skill.versions.length}>{skill.name}</option>)}
        </select>
        <select aria-label={t('skillWorkbench.copilot.selectVersion')} value={asset?.version ?? ''}
          disabled={viewAction.pending || !listedAsset || !versions.length}
          className={assetSelectClass}
          onChange={event => {
            if (listedAsset) browseAsset({ name: listedAsset.name, version: Number(event.target.value) }, undefined, active);
          }}>
          {asset && !versions.some(version => version.version === asset.version) &&
            <option value={asset.version}>v{asset.version}{draftValue ? ' (' + t('skillWorkbench.copilot.unpublished') + ')' : ''}</option>}
          {versions.map(version => <option key={version.version} value={version.version}>
            v{version.version}{version.version === listedAsset?.activeVersion ? ' (' + t('skillWorkbench.copilot.activeVersion') + ')' : ''}
          </option>)}
        </select>
        <WorkbenchAssetPicker projectId={projectId} disabled={viewAction.pending} selectionError={viewAction.failure} onChoose={browseAsset} />
      </div>
      <nav aria-label={t('skillWorkbench.skillWorkbench.workbenchView')} className="flex flex-wrap items-end gap-1 self-stretch xl:pl-6">
        {views(t).map(([item, label]) => <button type="button" key={item}
          className={cn('relative h-10 px-3 text-xs font-medium text-foreground-secondary disabled:cursor-not-allowed disabled:opacity-50',
            item === active && 'text-primary after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-primary')}
          aria-current={item === active ? 'page' : undefined} disabled={!asset || viewAction.pending}
          onClick={() => selectView(item)}>{label}</button>)}
      </nav>

      {reload && <Button size="sm" className="ml-auto" variant="ghost" onClick={reload}>{t('skillWorkbench.skillWorkbench.refreshProgress')}</Button>}
      {asset && <span className={cn('hidden shrink-0 rounded-md border border-border bg-background-secondary px-2 py-1 text-[10px] text-foreground-muted 2xl:inline-flex', !reload && 'ml-auto')}>
        {t(independent ? 'skillWorkbench.copilot.independentAssetVersion' : 'skillWorkbench.copilot.sessionWorkingVersion')}
      </span>}
    </header>
    {session?.diagnosisId && <TeamDiagnosisLinks key={projectId + '/' + session.diagnosisId}
      projectId={projectId} diagnosisId={session.diagnosisId} sessionId={session.id}/>}
    {independent && <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background-secondary px-5 py-1.5 text-[11px]">
      <p className="min-w-0 flex-1 break-words text-foreground-secondary">{sessionLabel
        ? t('skillWorkbench.copilot.browsingWithBinding', { browsing: assetLabel, bound: sessionLabel })
        : t('skillWorkbench.copilot.browsingWithoutBinding', { browsing: assetLabel })}</p>
      {sessionAsset && <Button size="sm" variant="outline" disabled={viewAction.pending}
        className="h-6 px-2 text-[11px]"
        onClick={() => setIndependent(undefined)}>{t('skillWorkbench.copilot.returnToSession')}</Button>}
      {session && !session.diagnosisId && <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]"
        disabled={viewAction.pending || generationBusy || session.stage === 'busy'} onClick={() => void viewAction.run(async signal => {
          const value = await api.bind(projectId, session.id, independent.name, independent.version, signal);
          if (!signal.aborted) { setIndependent(undefined); onSessionChanged?.(value); }
        })}>{t('skillWorkbench.skillWorkbench.linkPublishedVersion')}</Button>}
    </div>}
    <div className={cn('flex min-w-0 flex-1 flex-col', fileAsset ? 'min-h-0' : 'gap-5 p-5')}>
      {viewAction.failure && <div className={fileAsset ? 'shrink-0 p-4' : undefined}><ErrorDetails error={viewAction.failure.error} /></div>}
      {catalog?.error !== undefined && <div className={cn('space-y-2', fileAsset && 'shrink-0 p-4')}>
        <ErrorDetails error={catalog.error} />
        <Button type="button" size="sm" variant="outline" onClick={() => setCatalogRevision(value => value + 1)}>
          {t('skillWorkbench.copilot.retryCatalog')}
        </Button>
      </div>}
      {(active === 'detail' || showingDiagnosisBaseline) && (fileAsset ? <SkillDetailWorkspace files={fileAsset.files} actions={<>
        {registered && <Link href={`/skill-detail?${new URLSearchParams({ name: fileAsset.name, version: String(fileAsset.version) })}`}
          className="max-w-48 truncate text-xs font-medium text-primary hover:underline" title={assetLabel}>
          {assetLabel}
        </Link>}
        {!showingDiagnosisBaseline && draftActions && <WorkbenchStaticQuality key={qualityKey} projectId={projectId} name={fileAsset.name} version={fileAsset.version}
          sessionId={workbenchSessionId} workbenchSessionId={workbenchSessionId} savedRepairTask={repairTask} onChanged={reload} toolbar={draftActions} />}
      </>} /> : <WorkbenchEmpty />)}
      {active === 'evaluation' && asset && <WorkbenchStaticQuality key={qualityKey} projectId={projectId} name={asset.name} version={asset.version}
        sessionId={registered ? undefined : workbenchSessionId} workbenchSessionId={workbenchSessionId} savedRepairTask={repairTask}
        onChanged={reload} toolbar={draftActions ? { ...draftActions, onOpenEvaluation: undefined } : undefined} />}
      {active === 'experiment' && asset && (registered ? <WorkbenchExperiments key={contextKey} projectId={projectId}
        name={asset.name} version={asset.version} sessionId={workbenchSessionId} onChanged={reload} /> :
        <p className="text-sm text-foreground-muted">{t('skillWorkbench.skillWorkbench.publishTheDraftOrLinkAPublishedVersion')}</p>)}
      {showingDraftReport && draftReport}
      {active === 'optimization' && asset && !showingDraftReport && !showingDiagnosisBaseline && <SkillCandidateRecords key={contextKey}
        projectId={projectId} name={asset.name} version={asset.version} sessionId={registered ? undefined : workbenchSessionId}
        revision={session?.updatedAt ? Date.parse(session.updatedAt) : undefined}
        draftHistory={independent ? undefined : diagnosisHistory} requestedCandidate={independent ? undefined : requestedCandidate} workbench />}
    </div>
  </>;
  return renderLayout ? renderLayout(workspace, openSessionView, viewAction.pending,
    showingDraftReport || Boolean(!independent && active === 'optimization' && diagnosisHistory)) : workspace;
}

function WorkbenchEmpty() {
  const { t } = useI18n();
  return <div className="flex min-h-64 flex-1 items-center justify-center p-8">
    <div className="max-w-md text-center">
      <span className="mx-auto flex size-11 items-center justify-center rounded-xl border border-border bg-card text-primary shadow-sm">
        <FolderSearch className="size-5" />
      </span>
      <h2 className="mt-4 text-base font-semibold">{t('skillWorkbench.copilot.addSkill')}</h2>
      <p className="mt-1 text-sm leading-6 text-foreground-muted">{t('skillWorkbench.copilot.addSkillHelp')}</p>
    </div>
  </div>;
}

export function SkillWorkbench({ projectId, requestedId, basePath = '/skill-workbench' }: {
  projectId: string;
  requestedId?: string;
  basePath?: '/skill-workbench' | '/skills';
}) {
  const { t } = useI18n();
  const router = useRouter();
  const { run, pending, failure } = useWorkbenchAction();
  const [result, setResult] = useState<Result<WorkbenchSessionSummary[]>>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyFailure, setHistoryFailure] = useState<{ error: unknown }>();
  const [loadingHistoryId, setLoadingHistoryId] = useState<string>();
  const [preparedSession, setPreparedSession] = useState<{ projectId: string; session: WorkbenchSession }>();
  const historyRequest = useRef<AbortController>(undefined);
  const closeHistory = useCallback(() => {
    historyRequest.current?.abort();
    setHistoryOpen(false);
    setLoadingHistoryId(undefined);
    setHistoryFailure(undefined);
  }, []);
  useEffect(() => {
    if (!historyOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') closeHistory(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [historyOpen, closeHistory]);
  useEffect(() => {
    setPreparedSession(previous => previous?.projectId === projectId && previous.session.id === requestedId ? previous : undefined);
    return () => historyRequest.current?.abort();
  }, [projectId, requestedId]);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.listSessions(projectId, controller.signal).then(
      value => { if (!controller.signal.aborted) setResult({ value }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, refresh]);

  const sessions = result && 'value' in result ? result.value : undefined;
  const active = requestedId ?? sessions?.[0]?.id;
  const initialSession = preparedSession?.projectId === projectId && preparedSession.session.id === active
    ? preparedSession.session : undefined;
  const sessionHref = (id: string) => basePath + '?' + new URLSearchParams({ sessionId: id });
  const header = <div className="relative z-30 flex h-14 shrink-0 items-center gap-1.5 border-b border-border px-3">
    <div className="mr-auto flex min-w-0 items-center gap-2">
      <MessageSquareText className="size-4 shrink-0 text-primary" />
      <h2 className="truncate text-sm font-semibold">Skill Copilot</h2>
      <span className="size-1.5 shrink-0 rounded-full bg-success" aria-hidden />
    </div>
    <Button size="sm" variant="outline" type="button" aria-expanded={historyOpen}
      className={cn('px-2 text-[11px]', historyOpen && 'border-primary bg-primary-subtle text-primary')}
      aria-controls="skill-workbench-history-panel" onClick={() => historyOpen ? closeHistory() : setHistoryOpen(true)}>
      <History className="size-3.5" />{t('skillWorkbench.skillWorkbench.sessionHistory')}
    </Button>
    <Button size="sm" variant="outline" type="button" className="px-2 text-[11px]" disabled={pending} onClick={newConversation}>
      <Plus className="size-3.5" />{t('skillWorkbench.copilot.newConversation')}
    </Button>
  </div>;
  const history = historyOpen && <>
      <button type="button" className="absolute inset-0 z-20 cursor-default bg-foreground/5"
        aria-label={t('skillWorkbench.copilot.closeHistory')} onClick={closeHistory} />
      <nav id="skill-workbench-history-panel" aria-label={t('skillWorkbench.skillWorkbench.sessionHistory')}
        className="absolute right-3 top-3 z-30 flex max-h-[calc(100%-1.5rem)] w-[min(22rem,calc(100%-1.5rem))] flex-col overflow-hidden rounded-lg border border-border bg-card shadow-lg">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3 text-xs font-semibold">
          <History className="size-3.5 text-foreground-secondary" />{t('skillWorkbench.skillWorkbench.sessionHistory')}
          {sessions && <span className="ml-auto text-[10px] font-normal text-foreground-muted">
            {t('skillWorkbench.copilot.historyCount', { count: sessions.length })}
          </span>}
        </div>
        <div className="px-3 pb-1 pt-2 text-[10px] font-medium text-foreground-muted">{t('skillWorkbench.copilot.recentSessions')}</div>
        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2 [scrollbar-gutter:stable]">
          {!result && <p role="status" className="p-2 text-xs text-foreground-muted">{t('skillWorkbench.skillWorkbench.loadingSessionHistory')}</p>}
          {result && 'error' in result && <ErrorDetails error={result.error} />}
          {historyFailure && <ErrorDetails error={historyFailure.error} />}
          {loadingHistoryId && <p role="status" className="sr-only">{t('skillWorkbench.skillWorkbench.loadingWorkbenchSession')}</p>}
          {sessions?.length === 0 && <p className="p-2 text-xs text-foreground-muted">{t('skillWorkbench.skillWorkbench.thisProjectHasNoPreviousSessions')}</p>}
          {sessions?.map(session => <Link key={session.id} href={sessionHref(session.id)}
            aria-current={session.id === active ? 'page' : undefined} aria-busy={session.id === loadingHistoryId}
            onNavigate={event => { event.preventDefault(); void openHistorySession(session.id); }}
            className={cn('flex items-center gap-2 rounded-md px-2 py-2 text-xs', session.id === active
              ? 'bg-primary-subtle text-primary' : 'text-foreground-secondary hover:bg-background-secondary')}>
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-background-secondary text-foreground-muted">
              <Clock3 className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{session.title || t('optimization.skillOptimizationSessions.untitledSession')}</span>
              <span className="mt-0.5 block truncate text-[10px] text-foreground-muted">{session.skillName
                ? `${session.skillName} · v${session.workVersion ?? 0}`
                : t('skillWorkbench.copilot.noBoundSkill')}</span>
            </span>
          </Link>)}
        </div>
      </nav>
    </>;

  async function openHistorySession(id: string) {
    if (id === active) {
      closeHistory();
      return;
    }
    if (id === loadingHistoryId) return;
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    setLoadingHistoryId(id);
    setHistoryFailure(undefined);
    try {
      const session = await api.getSession(projectId, id, controller.signal);
      if (controller.signal.aborted) return;
      setPreparedSession({ projectId, session });
      setHistoryOpen(false);
      router.push(sessionHref(id));
    } catch (error) {
      if (!controller.signal.aborted) setHistoryFailure({ error });
    } finally {
      if (historyRequest.current === controller) {
        historyRequest.current = undefined;
        setLoadingHistoryId(undefined);
      }
    }
  }

  function newConversation() {
    closeHistory();
    void run(async signal => {
      const session = await api.create(projectId, t('optimization.skillGenerator.newSession'), signal);
      if (signal.aborted) return;
      setRefresh(value => value + 1);
      router.push(sessionHref(session.id));
    });
  }

  return <>
    <WorkspaceTopBar title={t('skillWorkbench.skillWorkbench.skillWorkbench')} actions={
      <Button size="sm" variant="outline" asChild>
        <Link href="/config/skills">{t('nav.skillManagement')}</Link>
      </Button>
    } />
    {active ? <SessionDetail key={JSON.stringify([projectId, active])} projectId={projectId} id={active}
      initialSession={initialSession} copilotHistory={history}
      copilotHeader={<>{header}{failure && <ErrorDetails error={failure.error} />}</>} onChanged={() => setRefresh(value => value + 1)} /> :
      <CopilotLayout header={header} history={history} conversation={<>
        {sessions?.length === 0 && <div className="mx-4 mt-3 shrink-0"><CopilotSessionContext /></div>}
        {failure && <ErrorDetails error={failure.error} />}
        {result && 'error' in result && <ErrorDetails error={result.error} />}
        <div className="m-auto max-w-[270px] p-4 text-center">
          <Sparkles className="mx-auto mb-3 size-6 text-primary" />
          <h3 className="text-sm font-semibold">{t('skillWorkbench.copilot.createSession')}</h3>
          <p className="mt-1 text-xs leading-5 text-foreground-muted">{t('skillWorkbench.copilot.createSessionHelp')}</p>
          <Button size="sm" className="mt-4" disabled={pending} onClick={newConversation}>
            <Plus className="size-3.5" />{t('skillWorkbench.skillWorkbench.newWorkbenchSession')}
          </Button>
        </div>
      </>} workspace={sessions ? <WorkbenchWorkspace projectId={projectId} /> : <WorkbenchEmpty />} />}
  </>;
}

'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/evaluation/InsightReadState';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorMessage } from '@/lib/api/observation';
import {
  createSkillOptimizationSessionApi, type OptimizationDraft, type OptimizationIteration, type OptimizationPlanItem, type PlanItemUpdate,
} from '@/lib/api/skill-optimization-session';

const api = createSkillOptimizationSessionApi();
const routeLabels = (t: Translate) => ({ core: t('optimization.skillOptimizationSessions.coreChange'), reference: t('optimization.skillOptimizationSessions.referenceDocumentation'), backlog: t('optimization.skillOptimizationSessions.defer') });
const itemLabels = (t: Translate) => ({ pending: t('optimization.skillOptimizationSessions.pending'), conflict: t('optimization.skillOptimizationSessions.awaitingResolution'), dismissed: t('optimization.skillOptimizationSessions.discarded'), deferred: t('optimization.skillOptimizationSessions.deferred'), applied: t('optimization.skillOptimizationSessions.applied') });
const planLabels = (t: Translate) => ({ running: t('optimization.skillOptimizationSessions.consolidating'), draft: t('optimization.skillOptimizationSessions.readyToRun'), failed: t('optimization.skillOptimizationSessions.consolidationFailed'), confirmed: t('optimization.skillOptimizationSessions.confirmed'), applied: t('optimization.skillOptimizationSessions.applied') });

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

export function SkillOptimizationSessions({ projectId, name, version, initialSessionId, backToWorkbench, onResolved, onDraftsChanged, embedded = false }: {
  projectId: string;
  name: string;
  version: number;
  initialSessionId?: string;
  backToWorkbench?: string;
  onResolved?: () => void;
  onDraftsChanged?: (id: string, drafts?: OptimizationIteration[]) => void;
  embedded?: boolean;
}) {
  const { t } = useI18n();
  const [selectedId, select] = useState(initialSessionId ?? '');
  const [revision, refresh] = useState(0);
  const [planRevision, refreshPlan] = useState(0);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ error: unknown }>();
  const [feedback, setFeedback] = useState('');
  const [streamText, setStreamText] = useState('');
  const [unsavedDraft, setUnsavedDraft] = useState<{ sessionId: string; draft: OptimizationDraft }>();
  const [publication, setPublication] = useState<{ name: string; version: number }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const listed = useInsightRead(useCallback((signal: AbortSignal) => api.list(projectId, name, version, signal),
    [projectId, name, version, revision]), !embedded);
  const id = selectedId || listed?.data?.sessions[0]?.id || '';
  const loaded = useInsightRead(useCallback((signal: AbortSignal) => api.detail(projectId, id, signal), [projectId, id, revision]), !!id);
  const loadedSession = loaded?.data?.session;
  const session = loadedSession?.skillName === name && loadedSession.baseVersion === version && loadedSession.id === id
    ? loadedSession : undefined;
  useEffect(() => { onDraftsChanged?.(id, session?.iterations); }, [id, onDraftsChanged, session]);
  const planState = useInsightRead(useCallback((signal: AbortSignal) => api.getPlan(projectId, id, signal),
    [projectId, id, planRevision]), !!session);
  const plan = planState?.data?.plan;
  const canRunPlan = plan && ['draft', 'confirmed'].includes(plan.status) &&
    plan.items.some(item => item.status === 'pending' && item.route !== 'backlog');

  useEffect(() => {
    if (plan?.status !== 'running') return;
    const timer = setTimeout(() => refreshPlan(value => value + 1), 2500);
    return () => clearTimeout(timer);
  }, [plan]);

  async function run(operation: (signal: AbortSignal) => Promise<void>, updatesPlan = false) {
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
      if (!controller.signal.aborted) {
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

  function send(planId?: string) {
    const userFeedback = feedback.trim();
    if (!session || (!planId && !userFeedback)) return;
    void run(async signal => {
      setStreamText('');
      const draft = await api.chat(projectId, {
        threadId: id, skillName: name, baseVersion: version, userFeedback, ...(planId && { planId }),
      }, delta => { if (!signal.aborted) setStreamText(value => value + delta); }, signal);
      if (signal.aborted) return;
      setFeedback('');
      if (draft) {
        setUnsavedDraft({ sessionId: id, draft });
        await saveDraft(id, draft, signal);
      }
      setStreamText('');
    }, true);
  }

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
    {failure && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    {publication && <p role="status" className="text-sm">{t('optimization.skillOptimizationSessions.adoptedAndActivated') + ' '}<Link className="text-primary hover:underline"
      href={`/skill-detail?${new URLSearchParams({ name: publication.name, version: String(publication.version) })}`}>v{publication.version}</Link>。</p>}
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
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">{t('optimization.skillOptimizationSessions.optimizationPlan')}</h3>
          <Button size="sm" variant="outline" disabled={pending || plan?.status === 'running'} onClick={() => void run(async signal => {
            await api.createPlan(projectId, id, name, version, signal);
          }, true)}>{t('optimization.skillOptimizationSessions.consolidateOptimizationPoints')}</Button>
        </div>
        <InsightReadState state={planState} loading={t('optimization.skillOptimizationSessions.loadingPlan')} />
        {planState?.data && !plan && <p className="text-sm text-foreground-muted">{t('optimization.skillOptimizationSessions.noPlanToRun')}</p>}
        {plan && <>
          <p className="text-sm text-foreground-muted" role="status">{planLabels(t)[plan.status]}</p>
          {plan.error && <p role="alert" className="text-sm text-error">
            {plan.error.message} · {plan.error.code}{' ' + t('optimization.skillCandidateRecords.errorId') + ' '}{plan.error.error_id}{' ' + t('optimization.skillCandidateRecords.requestId') + ' '}{plan.error.request_id}
          </p>}
          {!!plan.items.length && <ul className="space-y-2">{plan.items.map(item => (
            <PlanItemEditor item={item} key={JSON.stringify([item.id, item.route, item.status])}
              locked={pending || plan.status === 'applied' || plan.status === 'running'} update={input => void run(async signal => {
                await api.updatePlanItem(projectId, item.id, input, signal);
              }, true)} />
          ))}</ul>}
          {canRunPlan && <Button size="sm" disabled={pending} onClick={() => send(plan.id)}>{t('optimization.skillOptimizationSessions.executeThisPlan')}</Button>}
        </>}
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">{t('optimization.skillOptimizationSessions.optimizationConversation')}</h3>
        {!!session.messages.length && <ol className="space-y-2">{session.messages.map(message => (
          <li className="whitespace-pre-wrap break-words rounded border border-border p-2 text-sm" key={message.id}>
            <p className="mb-1 font-medium">{message.role === 'user' ? t('optimization.skillGenerator.you') : t('optimization.skillOptimizationSessions.optimizationAssistant')}</p>{message.content}
          </li>
        ))}</ol>}
        {streamText && <p className="whitespace-pre-wrap break-words rounded border border-border p-2 text-sm">{streamText}</p>}
        <form className="space-y-2" onSubmit={event => { event.preventDefault(); send(); }}>
          <label className="grid gap-1 text-sm">{t('optimization.skillOptimizationSessions.optimizationInstructions')}<textarea className="min-h-20 rounded-md border border-input bg-background p-2" value={feedback}
              disabled={pending} required maxLength={32768} onChange={event => setFeedback(event.target.value)} />
          </label>
          <Button type="submit" size="sm" disabled={pending || !feedback.trim()}>{pending ? t('optimization.skillOptimizationSessions.processing') : t('optimization.skillOptimizationSessions.submitOptimization')}</Button>
        </form>
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">{t('optimization.skillOptimizationSessions.draftHistory')}</h3>
        {unsavedDraft?.sessionId === id && <div className="space-y-2 rounded border border-border p-2 text-sm">
          <DraftPreview draft={unsavedDraft.draft} />
          <Button size="sm" variant="outline" disabled={pending} onClick={() =>
            void run(signal => saveDraft(id, unsavedDraft.draft, signal), true)}>{t('optimization.skillOptimizationSessions.retrySavingDraft')}</Button>
        </div>}
        {!session.iterations.length && <p className="text-sm text-foreground-muted">{t('optimization.skillOptimizationSessions.thisSessionHasNoSavedDrafts')}</p>}
        {!!session.iterations.length && <ul className="space-y-2">{session.iterations.map(draft => (
          <li key={draft.draftNumber} className="space-y-2 rounded border border-border p-2 text-sm">
            <p className="font-medium">{t('optimization.skillOptimizationSessions.draft')}{draft.draftNumber}</p>
            <DraftPreview draft={draft} />
            <Button size="sm" variant="outline" disabled={pending} onClick={() => {
              if (!window.confirm(t('optimization.skillOptimizationSessions.adoptDraftAsANewActiveVersionThe', { draftNumber: draft.draftNumber }))) return;
              void run(async signal => {
                const saved = await api.applyDraft(projectId, id, draft.draftNumber, signal);
                if (!signal.aborted) setPublication({ name: saved.skill.name, version: saved.version.version });
              }, true);
            }}>{t('optimization.skillOptimizationSessions.adoptDraft')}</Button>
          </li>
        ))}</ul>}
      </section>
    </>}
  </section>;
}

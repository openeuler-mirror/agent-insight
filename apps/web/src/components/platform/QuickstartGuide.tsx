'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { createQuickstartGuideApi, type QuickstartGuideState } from '@/lib/api/quickstart-guide';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

const guide = createQuickstartGuideApi();

const getStages = (t: Translate) => ([
  { id: 'access', label: t('platform.quickstartGuide.getConnected'), entries: [
    { name: t('nav.accessInstall'), href: '/accessconfig/install', detail: t('platform.quickstartGuide.chooseAFrameworkDownloadTheInstallScriptAnd') },
    { name: t('nav.modelRegistry'), href: '/modelconfig/registry', detail: t('platform.quickstartGuide.registerModelsForDiagnosisAndEvaluationTestThe') },
    { name: t('nav.webSearch'), href: '/modelconfig/web-search', detail: t('platform.quickstartGuide.enableAndConfigureWebSearchForSkillGeneration') },
  ] },
  { id: 'observe', label: t('nav.groupObserve'), entries: [
    { name: t('nav.agents'), href: '/agents', detail: t('platform.quickstartGuide.seeConnectedFrameworksRecentCallsAndAvailableTraces') },
    { name: t('nav.trace'), href: '/trace', detail: t('platform.quickstartGuide.inspectAgentExecutionAndSpanDetailsToInvestigate') },
  ] },
  { id: 'evaluate', label: t('nav.evalCenter'), entries: [
    { name: t('nav.experiments'), href: '/experiments', detail: t('platform.quickstartGuide.evaluateAnAgentWithExistingTracesOrGenerate') },
    { name: t('nav.evalDataset'), href: '/dataset', detail: t('platform.quickstartGuide.prepareInputsExpectedOutputsAndReusableCases') },
    { name: t('nav.evalMetrics'), href: '/metrics', detail: t('platform.quickstartGuide.chooseRulesForEvaluatingExecutionResultsConsistently') },
  ] },
  { id: 'diagnose', label: t('nav.fault'), entries: [
    { name: t('platform.quickstartGuide.diagnosisWorkspace'), href: '/fault', detail: t('platform.quickstartGuide.viewAbnormalExecutionsDiagnosisSessionsAndRelatedTraces') },
  ] },
  { id: 'optimize', label: t('nav.groupSkills'), entries: [
    { name: t('platform.quickstartGuide.skillLibrary'), href: '/skills', detail: t('platform.quickstartGuide.openSkillVersionsAndRunsToGenerateVerify') },
  ] },
] as const);

const sameDay = (value: string | null | undefined) => !!value && new Date(value).toDateString() === new Date().toDateString();

export function QuickstartGuide() {
  const { t } = useI18n();
  const [state, setState] = useState<QuickstartGuideState>();
  const [selected, setSelected] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  const operation = useRef<AbortController>(null);

  useEffect(() => {
    const read = new AbortController();
    setError(undefined);
    guide.read(read.signal).then(next => {
      if (!read.signal.aborted) setState(next);
    }, failure => {
      if (!read.signal.aborted) setError(failure);
    });
    return () => read.abort();
  }, [reload]);
  useEffect(() => () => operation.current?.abort(), []);

  const stages = getStages(t);
  const clamp = (index: number) => Math.min(Math.max(index, 0), stages.length - 1);
  const index = clamp(selected ?? state?.currentStep ?? 0);
  const stage = stages[index];
  const deferredToday = sameDay(state?.dismissedAt);
  const tracking = !!state && !state.guideDisabled && !deferredToday;
  const marked = state?.completedSteps.includes(stage.id) ? t('tracePage.statusSuccess') :
    state?.skippedSteps.includes(stage.id) ? t('platform.quickstartGuide.skipped') : t('platform.quickstartGuide.incomplete');

  async function update(change: Partial<QuickstartGuideState>, message: string) {
    if (!state || operation.current) return;
    const request = new AbortController();
    operation.current = request;
    setBusy(true);
    setError(undefined);
    setStatus('');
    try {
      const next = await guide.update(change, request.signal);
      if (request.signal.aborted) return;
      setState(next);
      if (change.currentStep !== undefined) setSelected(undefined);
      setStatus(message);
    } catch (failure) {
      if (!request.signal.aborted) setError(failure);
    } finally {
      operation.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  function select(next: number) {
    setSelected(next);
    if (tracking && next !== index) {
      void update({ currentStep: next, lastShownAt: new Date().toISOString() }, t('platform.quickstartGuide.guidePositionSaved'));
    }
  }

  function mark(progress: 'completedSteps' | 'skippedSteps') {
    if (!state) return;
    const completed = state.completedSteps.filter(id => id !== stage.id);
    const skipped = state.skippedSteps.filter(id => id !== stage.id);
    if (progress === 'completedSteps') completed.push(stage.id);
    else skipped.push(stage.id);
    void update({ currentStep: clamp(index + 1), completedSteps: completed, skippedSteps: skipped },
      progress === 'completedSteps' ? t('platform.quickstartGuide.stageMarkedComplete') : t('platform.quickstartGuide.stageSkipped'));
  }

  return (
    <div className="space-y-4">
      <nav aria-label={t('platform.quickstartGuide.quickStartStages')} className="flex flex-wrap gap-2">
        {stages.map((item, itemIndex) => <Button key={item.id} type="button" size="sm" disabled={busy}
          aria-pressed={index === itemIndex} variant={index === itemIndex ? 'default' : 'outline'} onClick={() => select(itemIndex)}>
          {item.label}
        </Button>)}
      </nav>

      <section className="space-y-3 rounded-md border border-border p-4" aria-label={stage.label}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-semibold">{stage.label}</h2>
          {state && <span className="text-sm text-foreground-muted">{marked}</span>}
        </div>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {stage.entries.map(entry => (
            <li key={entry.href}>
              <Link href={entry.href} className="flex h-full flex-col gap-2 rounded-md border border-border bg-background-secondary p-4 hover:border-primary">
                <span className="inline-flex items-center gap-2 font-medium text-primary">{entry.name}<ArrowRight size={15} aria-hidden /></span>
                <span className="text-sm text-foreground-muted">{entry.detail}</span>
              </Link>
            </li>
          ))}
        </ul>
        {tracking && <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy || index === 0} onClick={() => select(index - 1)}>{t('guide.buttons.prev')}</Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => mark('completedSteps')}>{t('platform.quickstartGuide.markComplete')}</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => mark('skippedSteps')}>{t('platform.quickstartGuide.skipThisStage')}</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy || index === stages.length - 1} onClick={() => select(index + 1)}>{t('guide.buttons.next')}</Button>
        </div>}
      </section>

      {error !== undefined && <div role="alert" className="space-y-2 text-sm">
        <p className="break-words text-error">{errorMessage(error)}</p>
        {error instanceof ApiRequestError && error.status === 401 &&
          <Link href="/login" className="text-primary hover:underline">{t('platform.quickstartGuide.connectToAProjectToSyncProgress')}</Link>}
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setReload(value => value + 1)}>{t('platform.quickstartGuide.reloadProgress')}</Button>
      </div>}
      {status && <p role="status" className="text-sm text-foreground-muted">{status}</p>}
      {state && <div className="flex flex-wrap gap-2">
        {tracking ? <>
          <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={() => void update({ dismissedAt: new Date().toISOString() }, t('platform.quickstartGuide.guidePausedForToday'))}>{t('platform.quickstartGuide.hideForToday')}</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={() => void update({ guideDisabled: true }, t('platform.quickstartGuide.guideTurnedOff'))}>{t('platform.quickstartGuide.turnOffGuide')}</Button>
        </> :
          <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={() => void update({ guideDisabled: false, dismissedAt: null }, t('platform.quickstartGuide.guideResumed'))}>{t('platform.quickstartGuide.resumeGuide')}</Button>}
        <Button type="button" size="sm" variant="outline" disabled={busy}
          onClick={() => {
            if (window.confirm(t('platform.quickstartGuide.resetGuideProgressCompletedAndSkippedMarkersWill'))) {
              void update({ currentStep: 0, completedSteps: [], skippedSteps: [], guideDisabled: false, dismissedAt: null }, t('platform.quickstartGuide.guideProgressReset'));
            }
          }}>{t('platform.quickstartGuide.resetProgress')}</Button>
      </div>}
    </div>
  );
}

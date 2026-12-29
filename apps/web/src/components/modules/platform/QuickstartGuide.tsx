'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Bot, Database, Download, Eye, FlaskConical, Globe2, LayoutGrid, Map, Network, Rocket, Route, Ruler, ScanSearch, Settings2, Sparkles } from 'lucide-react';
import { cn } from '@/lib/shared/utils';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { createQuickstartGuideApi, type QuickstartGuideState } from '@/lib/api/modules/foundation/quickstart/quickstart-guide';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';

const guide = createQuickstartGuideApi();

const getStages = (text: Translate) => ([
  { id: 'access', icon: Rocket, label: text('access.label'), hint: text('access.hint'),
    description: text('access.description'), advice: text('access.advice'),
    capabilities: [
      { name: text('access.install.name'), description: text('access.install.description'), href: '/accessconfig/install', icon: Download, action: text('access.install.action') },
      { name: text('access.registry.name'), description: text('access.registry.description'), href: '/modelconfig/registry', icon: Settings2 },
      { name: text('access.web-search.name'), description: text('access.web-search.description'), href: '/modelconfig/web-search', icon: Globe2 },
    ],
  },
  { id: 'observe', icon: Eye, label: text('observe.label'), hint: text('observe.hint'),
    description: text('observe.description'), advice: text('observe.advice'),
    capabilities: [
      { name: text('observe.agents.name'), description: text('observe.agents.description'), href: '/agents', icon: Bot },
      { name: text('observe.trace.name'), description: text('observe.trace.description'), href: '/trace', icon: Network },
    ],
  },
  { id: 'evaluate', icon: FlaskConical, label: text('evaluate.label'), hint: text('evaluate.hint'),
    description: text('evaluate.description'), advice: text('evaluate.advice'),
    capabilities: [
      { name: text('evaluate.experiments.name'), description: text('evaluate.experiments.description'), href: '/experiments', icon: FlaskConical },
      { name: text('evaluate.dataset.name'), description: text('evaluate.dataset.description'), href: '/dataset', icon: Database },
      { name: text('evaluate.metrics.name'), description: text('evaluate.metrics.description'), href: '/metrics', icon: Ruler },
    ],
  },
  { id: 'diagnose', icon: ScanSearch, label: text('diagnose.label'), hint: text('diagnose.hint'),
    description: text('diagnose.description'), advice: text('diagnose.advice'),
    capabilities: [
      { name: text('diagnose.fault.name'), description: text('diagnose.fault.description'), href: '/diagnosis', icon: ScanSearch },
    ],
  },
  { id: 'optimize', icon: Sparkles, label: text('optimize.label'), hint: text('optimize.hint'),
    description: text('optimize.description'), advice: text('optimize.advice'),
    capabilities: [
      { name: text('optimize.skills.name'), description: text('optimize.skills.description'), href: '/skill-opt', icon: LayoutGrid },
    ],
  },
]);

const sameDay = (value: string | null | undefined) => !!value && new Date(value).toDateString() === new Date().toDateString();

export function QuickstartGuide() {
  const { t } = useI18n();
  const [state, setState] = useState<QuickstartGuideState>();
  const [selected, setSelected] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(true);
  const [error, setError] = useState<unknown>();
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  const operation = useRef<AbortController>(null);

  useEffect(() => {
    const read = new AbortController();
    setError(undefined);
    guide.read(read.signal).then(next => {
      if (read.signal.aborted) return;
      setState(next);
      setSelected(undefined);
    }, failure => {
      if (read.signal.aborted) return;
      setState(undefined);
      setError(failure);
    }).finally(() => {
      if (!read.signal.aborted) setReading(false);
    });
    return () => read.abort();
  }, [reload]);
  useEffect(() => () => operation.current?.abort(), []);

  const text: Translate = (key, values) => t('platform.quickstartGuide.journey.' + key, values);
  const stages = getStages(text);
  const clamp = (index: number) => Math.min(Math.max(index, 0), stages.length - 1);
  const index = clamp(selected ?? state?.currentStep ?? 0);
  const stage = stages[index];
  const deferredToday = sameDay(state?.dismissedAt);
  const tracking = !!state && !state.guideDisabled && !deferredToday;
  const controlsDisabled = busy || reading;
  const needsLogin = error instanceof ApiRequestError && error.status === 401;
  const marked = state?.completedSteps.includes(stage.id) ? t('evaluation.experimentWorkspace.completed') :
    state?.skippedSteps.includes(stage.id) ? t('platform.quickstartGuide.skipped') : t('platform.quickstartGuide.incomplete');

  async function update(change: Partial<QuickstartGuideState>, message: string) {
    if (!state || reading || operation.current) return;
    const request = new AbortController();
    operation.current = request;
    setBusy(true);
    setError(undefined);
    setStatus('');
    try {
      const next = await guide.update(change, request.signal);
      if (request.signal.aborted) return;
      setState(next);
      setSelected(undefined);
      setStatus(message);
    } catch (failure) {
      if (!request.signal.aborted) {
        if (failure instanceof ApiRequestError && failure.status === 401) setState(undefined);
        if (change.currentStep !== undefined) setSelected(undefined);
        setError(failure);
      }
    } finally {
      operation.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  function select(next: number) {
    if (operation.current) return;
    setSelected(next);
    if (tracking && !reading && next !== index) {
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

  const StageIcon = stage.icon;
  return (
    <>
      <WorkspaceTopBar title={<span className="flex min-w-0 items-center gap-3 font-medium">
        <span className="truncate" aria-hidden>{text('title')}</span>
        <span className="truncate">{text('title')}</span>
      </span>} />
      <PageContainer variant="wide" className="gap-5 bg-background">
        <section className="rounded-lg border border-border bg-card p-4">
          <h2 className="font-semibold">{t('platform.codingDemo.title')}</h2>
          <p className="mt-1 text-sm text-foreground-secondary">{t('platform.codingDemo.description')}</p>
          <Button variant="outline" className="mt-3" asChild>
            <Link href="/demo/coding">{t('platform.codingDemo.open')}</Link>
          </Button>
        </section>
        <section className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-primary-border bg-primary-subtle px-2.5 py-1 text-xs font-medium text-primary">
              <Route className="size-3.5" />
              {text('kicker')}
            </div>
            <h2 className="text-2xl font-semibold tracking-tight text-foreground">{text('title')}</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-foreground-secondary">{text('description')}</p>
          </div>
          <div className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs font-medium text-foreground-secondary shadow-sm">
            <Map className="size-4 text-primary" />
            {text('scope', { stages: stages.length, capabilities: stages.reduce((sum, item) => sum + item.capabilities.length, 0) })}
          </div>
        </section>

        <div className="grid grid-cols-1 overflow-hidden rounded-xl border border-border bg-card shadow-sm sm:grid-cols-5" role="tablist" aria-label={text('kicker')}>
          {stages.map((stage, stepIndex) => {
            const selected = stepIndex === index;
            return (
              <button
                key={stage.id}
                id={`quickstart-tab-${stage.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`quickstart-panel-${stage.id}`}
                onClick={() => select(stepIndex)}
                disabled={busy}
                className={cn(
                  'group relative flex min-w-0 items-center gap-3 border-b border-border px-4 py-4 text-left transition-colors last:border-b-0 sm:block sm:border-b-0 sm:border-r sm:last:border-r-0',
                  selected ? 'bg-primary-subtle' : 'hover:bg-background-secondary',
                )}
              >
                <span className={cn(
                  'flex size-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors sm:mb-3',
                  selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border-dark bg-card text-foreground-secondary',
                )}>
                  {String(stepIndex + 1).padStart(2, '0')}
                </span>
                <span className="min-w-0">
                  <span className={cn('block truncate text-sm font-semibold', selected ? 'text-primary' : 'text-foreground')}>{stage.label}</span>
                  <span className="mt-0.5 block truncate text-xs text-foreground-muted">{stage.hint}</span>
                </span>
                {selected && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-primary" />}
              </button>
            );
          })}
        </div>

        <section
          id={`quickstart-panel-${stage.id}`}
          role="tabpanel"
          aria-labelledby={`quickstart-tab-${stage.id}`}
          className="grid min-h-[360px] grid-cols-1 overflow-hidden rounded-xl border border-border bg-card shadow-sm lg:grid-cols-[minmax(260px,0.8fr)_minmax(420px,1.6fr)]"
        >
          <div className="border-b border-border bg-background-secondary p-6 lg:border-b-0 lg:border-r">
            <div className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-lg border border-primary-border bg-primary-subtle text-primary">
                <StageIcon className="size-5" />
              </span>
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-foreground-muted">{text('stage')} {String(index + 1).padStart(2, '0')}</div>
                <h3 className="mt-0.5 text-lg font-semibold text-foreground">{stage.label}</h3>
              </div>
            </div>
            <p className="mt-5 text-sm leading-6 text-foreground-secondary">{stage.description}</p>
            <div className="mt-6 rounded-lg border border-primary-border bg-primary-subtle p-4">
              <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-primary">
                <Sparkles className="size-3.5" />
                {text('advice')}
              </div>
              <p className="text-xs leading-5 text-foreground-secondary">{stage.advice}</p>
            </div>
          </div>

          <div className="p-6">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-foreground">{text('capabilities')}</h3>
              <span className="rounded-full bg-background-secondary px-2.5 py-1 text-[11px] font-medium text-foreground-muted">
                {stage.capabilities.length} {text('entries')}
              </span>
            </div>
            <div className="space-y-2.5">
              {stage.capabilities.map(capability => {
                const CapabilityIcon = capability.icon;
                return (
                  <Link
                    key={capability.href}
                    href={capability.href}
                    className="group flex items-center gap-4 rounded-lg border border-border bg-card p-4 transition-all hover:border-primary-border hover:bg-primary-subtle hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background-secondary text-foreground-secondary transition-colors group-hover:border-primary-border group-hover:bg-card group-hover:text-primary">
                      <CapabilityIcon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-foreground">{capability.name}</span>
                      <span className="mt-1 block text-xs leading-5 text-foreground-secondary">{capability.description}</span>
                    </span>
                    <span className="hidden shrink-0 items-center gap-1 text-xs font-medium text-primary sm:inline-flex">
                      {capability.action ?? text('enter')}
                      <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        </section>
        <section aria-label={t('platform.quickstartGuide.quickStartStages')} className="space-y-3">
          {state && <div className="flex flex-wrap items-center gap-2">
            <p className="mr-1 text-sm text-foreground-muted">{marked}</p>
            {tracking && <>
              <Button type="button" size="sm" variant="outline" disabled={controlsDisabled || index === 0} onClick={() => select(index - 1)}>{t('guide.buttons.prev')}</Button>
              <Button type="button" size="sm" disabled={controlsDisabled} onClick={() => mark('completedSteps')}>{t('platform.quickstartGuide.markComplete')}</Button>
              <Button type="button" size="sm" variant="outline" disabled={controlsDisabled} onClick={() => mark('skippedSteps')}>{t('platform.quickstartGuide.skipThisStage')}</Button>
              <Button type="button" size="sm" variant="outline" disabled={controlsDisabled || index === stages.length - 1} onClick={() => select(index + 1)}>{t('guide.buttons.next')}</Button>
            </>}
            <div className="flex flex-wrap gap-2 sm:ml-auto">
              {tracking ? <>
                <Button type="button" size="sm" variant="outline" disabled={controlsDisabled}
                  onClick={() => void update({ dismissedAt: new Date().toISOString() }, t('platform.quickstartGuide.guidePausedForToday'))}>{t('platform.quickstartGuide.hideForToday')}</Button>
                <Button type="button" size="sm" variant="outline" disabled={controlsDisabled}
                  onClick={() => void update({ guideDisabled: true }, t('platform.quickstartGuide.guideTurnedOff'))}>{t('platform.quickstartGuide.turnOffGuide')}</Button>
              </> :
                <Button type="button" size="sm" variant="outline" disabled={controlsDisabled}
                  onClick={() => void update({ guideDisabled: false, dismissedAt: null }, t('platform.quickstartGuide.guideResumed'))}>{t('platform.quickstartGuide.resumeGuide')}</Button>}
              <Button type="button" size="sm" variant="outline" disabled={controlsDisabled}
                onClick={() => {
                  if (window.confirm(t('platform.quickstartGuide.resetGuideProgressCompletedAndSkippedMarkersWill'))) {
                    void update({ currentStep: 0, completedSteps: [], skippedSteps: [], guideDisabled: false, dismissedAt: null }, t('platform.quickstartGuide.guideProgressReset'));
                  }
                }}>{t('platform.quickstartGuide.resetProgress')}</Button>
            </div>
          </div>}
          {error !== undefined && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            <p className="break-words text-error">{errorMessage(error)}</p>
            {needsLogin
              ? <Link href="/login?returnTo=%2Fquickstart" className="text-primary hover:underline">{t('observation.session-login.sign-in')}</Link>
              : <Button type="button" variant="outline" size="sm" disabled={controlsDisabled} onClick={() => {
                setReading(true);
                setStatus('');
                setReload(value => value + 1);
              }}>{t('platform.quickstartGuide.reloadProgress')}</Button>}
          </div>}
          {reading && <p role="status" className="text-sm text-foreground-muted">{t('common.loading')}</p>}
          {!reading && status && <p role="status" className="text-sm text-foreground-muted">{status}</p>}
        </section>
      </PageContainer>
    </>
  );
}

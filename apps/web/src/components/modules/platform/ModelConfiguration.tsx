'use client';

import { useI18n } from '@/i18n/provider';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { BookOpen, CircleCheck, ExternalLink, HeartPulse, Info, Loader2, Plus, RefreshCw, Search, Server, Star, XCircle } from 'lucide-react';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createModelConfigClient, type ModelSettings, type ModelSummary } from '@/lib/api/modules/foundation/model-config/model-config';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';

import { ModelPricingManager } from './ModelPricingEditor';
import { ProviderPicker } from './ModelProviderPicker';
import type { LlmProvider } from '@/lib/modules/platform/model-provider-catalog';
import { RegisteredModelCard } from './RegisteredModelCard';
import { RegisteredModelEditor } from './RegisteredModelEditor';

const api = createModelConfigClient();
const displayedCapacity = 32;
type Result<T> = { data: T } | { error: unknown };

const modelVendors = [
  { id: 'openai', label: 'OpenAI', initials: 'OA', category: 'saas' },
  { id: 'anthropic', label: 'Anthropic', initials: 'AN', category: 'saas' },
  { id: 'deepseek-official', label: 'DeepSeek (Official)', initials: 'DS', category: 'regional' },
  { id: 'siliconflow', label: 'SiliconFlow', initials: 'SF', category: 'regional' },
  { id: 'custom', label: 'Custom', initials: 'CX', category: 'custom' },
] as const;

const vendor = (id: string) => modelVendors.find(item => item.id === id);
const modelCategory = (id: string) => vendor(id)?.category ?? 'custom';
const modelProviderLabel = (id: string) => vendor(id)?.label ?? id;

function RequestError({ error }: { error: unknown }) {
  const { t } = useI18n();
  return (
    <div role="alert" className="space-y-2 rounded-md border border-border p-4">
      <p className="break-words text-sm text-error">{errorMessage(error)}</p>
      {error instanceof ApiRequestError && error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link>}
    </div>
  );
}

function useModelSettings(projectId: string, registry = false) {
  const [result, setResult] = useState<Result<ModelSettings>>();
  const [revision, setRevision] = useState(0);
  const activeRead = useRef<AbortController>(null);
  useEffect(() => {
    const controller = new AbortController();
    activeRead.current = controller;
    (registry ? api.getRegistry : api.getSettings)(projectId, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ data }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, registry, revision]);
  const replace = (next: Result<ModelSettings> | undefined) => {
    activeRead.current?.abort();
    setResult(next);
  };
  return [result, replace, () => setRevision(value => value + 1)] as const;
}

type ConnectionCheck =
  | { state: 'checking' | 'cancelled' }
  | { state: 'success'; elapsedMs: number; timeoutMs: number }
  | { state: 'failed' | 'timeout'; failure: unknown };

function ModelHealthBadge({ state }: { state?: ConnectionCheck['state'] }) {
  const { t } = useI18n();
  if (state === 'success') return <span className="inline-flex items-center gap-1 rounded-md bg-success-subtle px-2 py-0.5 text-success">
    <CircleCheck size={11} aria-hidden />{t('platform.modelRegistry.connectionHealthy')}
  </span>;
  if (state === 'checking') return <span className="inline-flex items-center gap-1 rounded-md bg-primary-subtle px-2 py-0.5 text-primary">
    <Loader2 size={11} className="animate-spin" aria-hidden />{t('platform.modelRegistry.connectionChecking')}
  </span>;
  if (state === 'failed' || state === 'timeout' || state === 'cancelled') return <span className="inline-flex items-center gap-1 rounded-md bg-error-subtle px-2 py-0.5 text-error">
    <XCircle size={11} aria-hidden />{t(state === 'timeout' ? 'platform.modelRegistry.connectionTimedOut' : state === 'failed' ? 'platform.modelRegistry.connectionFailed' : 'platform.modelConfiguration.cancelled')}
  </span>;
  return <span className="rounded-md bg-background-secondary px-2 py-0.5 text-foreground-muted">
    {t('platform.modelConfiguration.notChecked')}
  </span>;
}

function RegisteredModels({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [result, setResult, reload] = useModelSettings(projectId, true);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | 'saas' | 'regional' | 'custom'>('all');
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<{ model?: ModelSummary; preset?: LlmProvider }>();
  const [deleteTarget, setDeleteTarget] = useState<ModelSummary>();
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [health, setHealth] = useState(new Map<string, ConnectionCheck>());
  const inflight = useRef<AbortController>(null);
  const updating = useRef(false);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => () => {
    inflight.current?.abort();
    inflight.current = null;
  }, []);
  useEffect(() => {
    const dialog = deleteDialog.current;
    if (!deleteTarget || !dialog) return;
    const preventCancel = (event: Event) => { if (updating.current) event.preventDefault(); };
    const preventEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dialog.open && updating.current) event.preventDefault();
    };
    dialog.addEventListener('cancel', preventCancel);
    document.addEventListener('keydown', preventEscape, true);
    if (!dialog.open) dialog.showModal();
    return () => {
      dialog.removeEventListener('cancel', preventCancel);
      document.removeEventListener('keydown', preventEscape, true);
    };
  }, [deleteTarget]);
  if (!result) return <p role="status" className="text-sm text-foreground-muted">{t('platform.modelConfiguration.loadingRegisteredModels')}</p>;
  if ('error' in result) return <RequestError error={result.error} />;

  const { configs, activeConfigId } = result.data;
  const locked = !!editing || testing || busy;

  async function testModels() {
    if (inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    setTesting(true);
    setHealth(previous => {
      const next = new Map(previous);
      for (const model of configs) next.set(model.id, { state: 'checking' });
      return next;
    });
    try {
      await Promise.all(configs.map(async ({ id }) => {
        let status: ConnectionCheck;
        try {
          const { elapsedMs, timeoutMs } = await api.testModel(projectId, { configId: id }, controller.signal);
          status = { state: 'success', elapsedMs, timeoutMs };
        } catch (failure) {
          const timedOut = failure instanceof ApiRequestError && failure.details.code === 'MODEL_CONNECTION_TIMEOUT';
          status = { state: timedOut ? 'timeout' : 'failed', failure };
        }
        if (!controller.signal.aborted) setHealth(previous => new Map(previous).set(id, status));
      }));
    } finally {
      if (inflight.current === controller) {
        inflight.current = null;
        setTesting(false);
      }
    }
  }

  function connectionStatus(id: string) {
    const check = health.get(id);
    switch (check?.state) {
      case 'checking': return t('platform.modelConfiguration.checkingConnection');
      case 'cancelled': return t('platform.modelConfiguration.cancelled');
      case 'success': return t('platform.modelRegistry.connectionPassedDetails', {
        elapsed: (check.elapsedMs / 1000).toFixed(1), limit: check.timeoutMs / 1000,
      });
      case 'timeout':
      case 'failed': return errorMessage(check.failure);
      default: return t('platform.modelConfiguration.notChecked');
    }
  }

  async function updateModel(action: 'activateModel' | 'deleteModel', model: ModelSummary) {
    if (locked || updating.current) return;
    updating.current = true;
    deleteDialog.current?.setAttribute('closedby', 'none');
    setBusy(true);
    setFeedback('');
    setError(undefined);
    try {
      const next = await api.updateSettings(projectId, { action, configId: model.id });
      setResult({ data: next });
      reload();
      deleteDialog.current?.close();
      setDeleteTarget(undefined);
      setFeedback(action === 'activateModel' ? t('platform.modelConfiguration.defaultModelChanged') : t('platform.modelConfiguration.modelRemoved'));
    } catch (failure) {
      setError(failure);
    } finally {
      updating.current = false;
      deleteDialog.current?.removeAttribute('closedby');
      setBusy(false);
    }
  }

  const search = query.trim().toLowerCase();
  const entries = configs.filter(model =>
    (category === 'all' || modelCategory(model.provider) === category) &&
    [model.name, model.model, modelProviderLabel(model.provider), model.baseUrl].some(value => value?.toLowerCase().includes(search)),
  );
  const defaultModel = configs.find(model => model.id === activeConfigId);
  const providerCount = new Set(configs.map(model => model.provider)).size;

  return <div className="@container/model-registry space-y-4">
    {feedback && <p role="status" className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-sm text-success">{feedback}</p>}
    {error !== undefined && !deleteTarget && <RequestError error={error} />}
    {editing ? <RegisteredModelEditor key={editing.model?.id ?? editing.preset?.id} projectId={projectId}
      model={editing.model} preset={editing.preset} close={options => {
        if (options?.latest) setResult({ data: options.latest });
        if (options?.refresh) {
          setResult(undefined);
          reload();
        }
        const checkedModel = editing.model;
        if (options && checkedModel) setHealth(current => {
          const next = new Map(current);
          next.delete(checkedModel.id);
          return next;
        });
        setEditing(undefined);
      }}
      reselect={editing.model ? undefined : () => { setEditing(undefined); setPicking(true); }}
      finished={(data, name, test) => {
        const added = editing.model ? [] : data.configs.filter(model =>
          model.name === name && !configs.some(previous => previous.id === model.id));
        const savedId = editing.model?.id ?? (added.length === 1 ? added[0].id : undefined);
        if (savedId) {
          setHealth(previous => new Map(previous).set(savedId, { state: 'success', ...test }));
        }
        setResult({ data });
        reload();
        setFeedback(t('platform.registeredModelEditor.modelConfigurationSavedConnectionTestTookMs', { elapsedMs: test.elapsedMs }));
        setEditing(undefined);
      }} /> : picking ? <ProviderPicker onCancel={() => setPicking(false)} onPick={preset => {
      setPicking(false);
      setEditing({ preset });
    }} /> : <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <p className="max-w-3xl text-[13px] leading-6 text-foreground-secondary">{t('platform.modelRegistry.description')}</p>
        <Button type="button" size="sm" onClick={() => { setPicking(true); setFeedback(''); }}>
          <Plus size={15} />{t('platform.modelRegistry.newModel')}
        </Button>
      </div>
      <div className="grid items-start gap-[22px] @min-[680px]/model-registry:grid-cols-[minmax(0,1fr)_300px]">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <label className="relative w-[280px] max-w-full">
              <Search size={14} className="pointer-events-none absolute top-2.5 left-2.5 text-foreground-muted" />
              <Input value={query} onChange={event => setQuery(event.target.value)} className="pl-[2rem]!"
                placeholder={t('platform.modelRegistry.search')} aria-label={t('platform.modelRegistry.search')} />
            </label>
            <div className="flex flex-wrap gap-1">
              {(['all', 'saas', 'regional', 'custom'] as const).map(item => {
                const count = item === 'all' ? configs.length : configs.filter(model => modelCategory(model.provider) === item).length;
                return <button type="button" key={item} aria-pressed={category === item} data-active={category === item}
                  className="ai-filter-chip inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium"
                  onClick={() => setCategory(item)}>
                  {t('platform.modelRegistry.' + item)}
                  {!!count && <span className="ai-filter-chip__count">{count}</span>}
                </button>;
              })}
            </div>
          </div>
          <h2 className="flex items-center gap-2 border-b border-border pb-2 text-sm font-semibold">
            {t('platform.modelConfiguration.registeredModels')}
            <span className="rounded-full border border-border bg-background-secondary px-2 text-xs text-foreground-muted">{entries.length}</span>
            <span className="ml-auto text-xs font-normal text-foreground-muted">
              {t('platform.modelRegistry.displayedCapacity', { count: configs.length, capacity: displayedCapacity })}
            </span>
          </h2>
          {!entries.length ? <div className="flex flex-col items-center rounded-xl border border-dashed border-border-dark bg-card px-6 py-10">
            <span className="mb-3 grid size-11 place-items-center rounded-[10px] bg-background-secondary text-foreground-muted">
              <Server size={20} aria-hidden />
            </span>
            <h3 className="mb-1 text-[13.5px] font-medium">{t(configs.length
              ? 'platform.modelConfiguration.noMatchingModels' : 'platform.modelRegistry.noRegisteredModels')}</h3>
            <p className="mb-3.5 max-w-[360px] text-center text-xs text-foreground-muted">{t(configs.length
              ? 'platform.modelRegistry.emptyFilterHint' : 'platform.modelRegistry.firstModelHint')}</p>
            <Button type="button" size="sm" variant={configs.length ? 'outline' : 'default'} onClick={() => {
              if (configs.length) { setQuery(''); setCategory('all'); } else setPicking(true);
            }}>
              {!configs.length && <Plus size={14} aria-hidden />}
              {t(configs.length ? 'platform.modelRegistry.resetFilters' : 'platform.modelRegistry.firstModel')}
            </Button>
          </div> : <ul className="space-y-2.5">
            {entries.map(model => <li key={model.id} className="@container/model-card">
              <RegisteredModelCard model={model} active={model.id === activeConfigId} disabled={locked}
                provider={modelProviderLabel(model.provider)} initials={vendor(model.provider)?.initials ?? model.provider.slice(0, 2).toUpperCase()}
                health={health.get(model.id)?.state}
                activate={() => void updateModel('activateModel', model)} edit={() => setEditing({ model })} remove={() => {
                  setError(undefined);
                  setDeleteTarget(model);
                }} />
            </li>)}
          </ul>}
          <p className="mt-6 flex items-center gap-3 rounded-[10px] border border-dashed border-border-dark bg-background-secondary px-4 py-3.5 text-xs text-foreground-secondary">
            <span className="grid size-[30px] shrink-0 place-items-center rounded-lg bg-primary-subtle text-primary"><Info size={16} aria-hidden /></span>
            <span><strong className="font-semibold text-foreground">{t('platform.webSearch.tip')}</strong> · {t('platform.modelRegistry.defaultUsage')}</span>
          </p>
        </div>
        <aside className="min-w-0 space-y-3.5 self-start @min-[680px]/model-registry:sticky @min-[680px]/model-registry:top-0">
          <section className="flex flex-col gap-2.5 rounded-xl border border-card-border bg-card px-4 pt-3.5 pb-3">
            <h2 className="flex items-center gap-[7px] border-b border-border pb-2 text-[13px] font-semibold"><Star size={13} className="text-primary" />{t('platform.modelRegistry.currentDefault')}</h2>
            {defaultModel ? <dl className="[&>div]:flex [&>div]:min-w-0 [&>div]:items-center [&>div]:gap-3
              [&>div]:border-b [&>div]:border-dashed [&>div]:border-border [&>div]:py-[5px]
              [&_dt]:shrink-0 [&_dt]:text-[11.5px] [&_dt]:text-foreground-muted
              [&_dd]:min-w-0 [&_dd]:flex-1 [&_dd]:truncate [&_dd]:text-right [&_dd]:text-xs">
              <div><dt>{t('platform.modelRegistry.defaultName')}</dt><dd className="font-semibold">{defaultModel.name}</dd></div>
              <div><dt>Provider</dt><dd className="font-mono">{defaultModel.provider}</dd></div>
              <div><dt>Model</dt><dd className="font-mono">{defaultModel.model || '—'}</dd></div>
              {defaultModel.baseUrl && <div>
                <dt>Base URL</dt>
                <dd className="font-mono" title={defaultModel.baseUrl}>{defaultModel.baseUrl}</dd>
              </div>}
              <div><dt>{t('platform.modelRegistry.registeredCount')}</dt><dd>{configs.length} / {displayedCapacity}</dd></div>
              <div><dt>{t('platform.modelRegistry.providers')}</dt><dd>{providerCount}</dd></div>
            </dl> : <p className="py-1 text-xs text-foreground-muted">{t('platform.modelRegistry.noDefault')}</p>}
          </section>
          <section className="rounded-xl border border-border bg-card p-4">
            <h2 className="mb-3 flex items-center gap-2 border-b border-border pb-2 text-sm font-semibold"><HeartPulse size={13} className="text-success" />{t('platform.modelRegistry.healthCheck')}</h2>
            {!configs.length && <p className="text-xs text-foreground-muted">{t('platform.modelRegistry.nothingToCheck')}</p>}
            {configs.length > 0 && <ul className="mb-3 space-y-2">
              {configs.map(model => <li key={model.id} className="space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate" title={model.model || model.name}>{model.model || model.name}</span>
                  <ModelHealthBadge state={health.get(model.id)?.state} />
                </div>
                {(health.get(model.id)?.state === 'success' || health.get(model.id)?.state === 'failed' || health.get(model.id)?.state === 'timeout') &&
                  <p className="break-words text-foreground-muted">{connectionStatus(model.id)}</p>}
              </li>)}
            </ul>}
            {testing && <Button type="button" variant="ghost" size="sm" onClick={() => {
              inflight.current?.abort();
              setHealth(previous => new Map([...previous].map(([id, value]) => [id, value.state === 'checking' ? { state: 'cancelled' } : value])));
            }}>{t('platform.modelRegistry.cancelChecks')}</Button>}
            {configs.length > 0 && <Button type="button" variant="outline" size="sm" className="w-full" disabled={locked} onClick={() => void testModels()}>
              <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />{t(testing ? 'platform.modelRegistry.checking' : 'platform.modelRegistry.recheck')}
            </Button>}
          </section>
          <section className="rounded-xl border border-border bg-card p-4">
            <h2 className="mb-2 flex items-center gap-2 border-b border-border pb-2 text-sm font-semibold">
              <BookOpen size={13} className="text-foreground-secondary" />{t('platform.modelRegistry.relatedDocs')}
            </h2>
            <ul className="space-y-0.5">
              {['platform.registeredModelEditor.obtainApiKey', 'platform.modelRegistry.credentialRotation', 'platform.modelRegistry.bestPractices'].map(key => <li key={key}>
                <a href="#" className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs text-foreground-secondary hover:bg-background-secondary">
                  {t(key)}<ExternalLink size={12} className="shrink-0 text-foreground-muted" aria-hidden />
                </a>
              </li>)}
            </ul>
          </section>
        </aside>
      </div>
    </>}
    {deleteTarget && <dialog ref={deleteDialog} role="alertdialog" aria-labelledby="remove-model-heading" aria-describedby="remove-model-description"
      aria-busy={busy || undefined} onClose={() => { setDeleteTarget(undefined); setError(undefined); }}
      onPointerDown={event => { if (!updating.current && event.target === event.currentTarget) deleteDialog.current?.close(); }}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto overscroll-contain rounded-xl border border-border bg-card text-foreground shadow-lg backdrop:bg-foreground/25">
      <div className="space-y-3 p-5">
        <h2 id="remove-model-heading" className="font-semibold">{t('platform.modelRegistry.removeModelTitle')}</h2>
        <p id="remove-model-description" className="break-words text-sm text-foreground-secondary">{t('platform.modelRegistry.removeModelDescription', { name: deleteTarget.name })}</p>
        {error !== undefined && <RequestError error={error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" autoFocus disabled={busy} onClick={() => {
            if (!updating.current) deleteDialog.current?.close();
          }}>{t('common.cancel')}</Button>
          <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void updateModel('deleteModel', deleteTarget)}>{t('common.delete')}</Button>
        </div>
      </div>
    </dialog>}
  </div>;
}

export function ModelRegistry({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  return <>
    <WorkspaceTopBar title={t('nav.modelRegistry')} />
    <div className="mx-auto w-full max-w-[1320px] px-7 py-6">
      <section className="space-y-3 pb-8" aria-label={t('platform.modelConfiguration.registeredModels')}><RegisteredModels projectId={projectId} /></section>
    </div>
    <ModelPricingManager />
  </>;
}

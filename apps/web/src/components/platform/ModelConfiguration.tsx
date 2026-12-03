'use client';

import { useI18n } from '@/i18n/provider';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { HeartPulse, Info, Plus, RefreshCw, Search, Server, Star } from 'lucide-react';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createModelConfigClient, type ModelSettings, type ModelSummary } from '@/lib/api/model-config';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

import { ModelPricingManager } from './ModelPricingEditor';
import { ProviderPicker } from './ModelProviderPicker';
import type { LlmProvider } from '@/lib/model-provider-catalog';
import { RegisteredModelCard } from './RegisteredModelCard';
import { RegisteredModelEditor } from './RegisteredModelEditor';

const api = createModelConfigClient();
type Result<T> = { data: T } | { error: unknown };

const modelVendors = [
  { id: 'openai', label: 'OpenAI', initials: 'OA', category: 'saas' },
  { id: 'anthropic', label: 'Anthropic', initials: 'AN', category: 'saas' },
  { id: 'deepseek-official', label: 'DeepSeek', initials: 'DS', category: 'regional' },
  { id: 'siliconflow', label: 'SiliconFlow', initials: 'SF', category: 'regional' },
  { id: 'custom', label: 'platform.modelRegistry.custom', initials: 'CX', category: 'custom' },
] as const;

const vendor = (id: string) => modelVendors.find(item => item.id === id);
const modelCategory = (id: string) => vendor(id)?.category ?? 'custom';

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
  useEffect(() => {
    const controller = new AbortController();
    (registry ? api.getRegistry : api.getSettings)(projectId, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ data }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId, registry, revision]);
  return [result, setResult, () => setRevision(value => value + 1)] as const;
}

type ConnectionCheck =
  | { state: 'checking' | 'cancelled' }
  | { state: 'success'; elapsedMs: number }
  | { state: 'failed'; failure: unknown };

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
  useEffect(() => () => inflight.current?.abort(), []);
  if (!result) return <p role="status" className="text-sm text-foreground-muted">{t('platform.modelConfiguration.loadingRegisteredModels')}</p>;
  if ('error' in result) return <RequestError error={result.error} />;

  const { configs, activeConfigId } = result.data;
  const locked = !!editing || testing || busy;

  async function testModels(models: ModelSummary[]) {
    if (inflight.current) return;
    const controller = new AbortController();
    inflight.current = controller;
    setTesting(true);
    setHealth(previous => {
      const next = new Map(previous);
      for (const model of models) next.set(model.id, { state: 'checking' });
      return next;
    });
    try {
      await Promise.all(models.map(async ({ id }) => {
        let status: ConnectionCheck;
        try {
          const { elapsedMs } = await api.testModel(projectId, { configId: id }, controller.signal);
          status = { state: 'success', elapsedMs };
        } catch (failure) {
          status = { state: 'failed', failure };
        }
        if (!controller.signal.aborted) setHealth(previous => new Map(previous).set(id, status));
      }));
    } finally {
      inflight.current = null;
      if (!controller.signal.aborted) setTesting(false);
    }
  }

  function connectionStatus(id: string) {
    const check = health.get(id);
    switch (check?.state) {
      case 'checking': return t('platform.modelConfiguration.checkingConnection');
      case 'cancelled': return t('platform.modelConfiguration.cancelled');
      case 'success': return t('platform.modelConfiguration.connectionSuccessfulMs', { elapsedMs: check.elapsedMs });
      case 'failed': return errorMessage(check.failure);
      default: return t('platform.modelConfiguration.notChecked');
    }
  }

  async function updateModel(action: 'activateModel' | 'deleteModel', model: ModelSummary) {
    if (locked) return;
    setBusy(true);
    setFeedback('');
    setError(undefined);
    try {
      const next = await api.updateSettings(projectId, { action, configId: model.id });
      setResult({ data: next });
      reload();
      setDeleteTarget(undefined);
      setFeedback(action === 'activateModel' ? t('platform.modelConfiguration.defaultModelChanged') : t('platform.modelConfiguration.modelRemoved'));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const search = query.trim().toLowerCase();
  const entries = configs.filter(model =>
    (category === 'all' || modelCategory(model.provider) === category) &&
    [model.name, model.model, model.provider, model.baseUrl].some(value => value?.toLowerCase().includes(search)),
  );
  const modelName = (provider: string) => {
    const label = vendor(provider)?.label ?? provider;
    return label === 'platform.modelRegistry.custom' ? t(label) : label;
  };
  const defaultModel = configs.find(model => model.id === activeConfigId);
  const providerCount = new Set(configs.map(model => model.provider)).size;

  return <div className="space-y-4">
    {feedback && <p role="status" className="rounded-md border border-success-border bg-success-subtle px-3 py-2 text-sm text-success">{feedback}</p>}
    {error !== undefined && <RequestError error={error} />}
    {editing ? <RegisteredModelEditor key={editing.model?.id ?? editing.preset?.id} projectId={projectId}
      model={editing.model} preset={editing.preset} close={() => setEditing(undefined)} finished={(data, message) => {
        setResult({ data });
        reload();
        setFeedback(message);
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
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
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
              {t(configs.length ? 'tracePage.resetFilters' : 'platform.modelRegistry.firstModel')}
            </Button>
          </div> : <ul className="space-y-2.5">
            {entries.map(model => <li key={model.id}>
              <RegisteredModelCard model={model} active={model.id === activeConfigId} disabled={locked}
                provider={modelName(model.provider)} initials={vendor(model.provider)?.initials ?? model.provider.slice(0, 2).toUpperCase()}
                health={health.get(model.id)?.state} feedback={connectionStatus(model.id)}
                activate={() => void updateModel('activateModel', model)} edit={() => setEditing({ model })} remove={() => setDeleteTarget(model)} />
            </li>)}
          </ul>}
          <p className="mt-6 flex items-center gap-3 rounded-[10px] border border-dashed border-border-dark bg-background-secondary px-4 py-3.5 text-xs text-foreground-secondary">
            <span className="grid size-[30px] shrink-0 place-items-center rounded-lg bg-primary-subtle text-primary"><Info size={16} aria-hidden /></span>
            <span><strong className="font-semibold text-foreground">{t('platform.webSearch.tip')}</strong> · {t('platform.modelRegistry.defaultUsage')}</span>
          </p>
        </div>
        <aside className="space-y-3">
          <section className="rounded-xl border border-border bg-card p-4">
            <h2 className="mb-3 flex items-center gap-2 border-b border-border pb-2 text-sm font-semibold"><Star size={13} className="text-primary" />{t('platform.modelRegistry.currentDefault')}</h2>
            {defaultModel ? <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
              <dt className="text-foreground-muted">{t('platform.modelConfiguration.configurationName')}</dt><dd className="truncate font-medium">{defaultModel.name}</dd>
              <dt className="text-foreground-muted">{t('platform.modelConfiguration.provider')}</dt><dd className="truncate">{modelName(defaultModel.provider)}</dd>
              <dt className="text-foreground-muted">{t('dashboard.model')}</dt><dd className="truncate">{defaultModel.model || '—'}</dd>
              {defaultModel.baseUrl && <>
                <dt className="text-foreground-muted">{t('platform.registeredModelEditor.serviceUrl')}</dt>
                <dd className="truncate font-mono" title={defaultModel.baseUrl}>{defaultModel.baseUrl}</dd>
              </>}
              <dt className="text-foreground-muted">{t('platform.modelConfiguration.registeredModels')}</dt><dd>{configs.length}</dd>
              <dt className="text-foreground-muted">{t('platform.modelRegistry.providers')}</dt><dd>{providerCount}</dd>
            </dl> : <p className="text-xs text-foreground-muted">{t('platform.modelRegistry.noDefault')}</p>}
          </section>
          <section className="rounded-xl border border-border bg-card p-4">
            <h2 className="mb-3 flex items-center gap-2 border-b border-border pb-2 text-sm font-semibold"><HeartPulse size={13} className="text-success" />{t('platform.modelRegistry.healthCheck')}</h2>
            {!configs.length && <p className="text-xs text-foreground-muted">{t('platform.modelRegistry.nothingToCheck')}</p>}
            {configs.length > 0 && <ul className="mb-3 space-y-2">
              {configs.map(model => <li key={model.id} className="space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate" title={model.model || model.name}>{model.model || model.name}</span>
                  <Button type="button" variant="ghost" size="sm" className="h-7" disabled={locked} onClick={() => void testModels([model])}>
                    {t('platform.modelConfiguration.testConnection')}
                  </Button>
                </div>
                <p className="break-words text-foreground-muted">{connectionStatus(model.id)}</p>
              </li>)}
            </ul>}
            {configs.length > 0 && <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => void testModels(configs)}>
              <RefreshCw size={13} className={testing ? 'animate-spin' : ''} />{t('platform.modelConfiguration.checkAllConnections')}
            </Button>}
            {testing && <Button type="button" variant="ghost" size="sm" onClick={() => {
              inflight.current?.abort();
              setTesting(false);
              setHealth(previous => new Map([...previous].map(([id, value]) => [id, value.state === 'checking' ? { state: 'cancelled' } : value])));
            }}>{t('platform.modelConfiguration.cancelConnectionChecks')}</Button>}
          </section>
        </aside>
      </div>
    </>}
    {deleteTarget && <div className="fixed inset-0 z-50 grid place-items-center bg-foreground/20 p-4">
      <section role="alertdialog" aria-modal="true" aria-labelledby="remove-model-heading" className="w-full max-w-sm space-y-3 rounded-lg border border-border bg-card p-5 shadow-xl">
        <h2 id="remove-model-heading" className="font-semibold">{t('platform.modelRegistry.removeModelTitle')}</h2>
        <p className="text-sm text-foreground-secondary">{t('platform.modelConfiguration.removeModel', { name: deleteTarget.name })}</p>
        {error !== undefined && <RequestError error={error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setDeleteTarget(undefined)}>{t('common.cancel')}</Button>
          <Button type="button" variant="destructive" size="sm" disabled={busy} onClick={() => void updateModel('deleteModel', deleteTarget)}>{t('platform.modelConfiguration.remove')}</Button>
        </div>
      </section>
    </div>}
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

'use client';

import { useI18n } from '@/i18n/provider';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createModelConfigClient, type ModelPrice, type ModelPricing, type ModelSettings, type ModelSummary } from '@/lib/api/model-config';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

import { ModelPricingEditor } from './ModelPricingEditor';
import { RegisteredModelEditor } from './RegisteredModelEditor';

const api = createModelConfigClient();
type Result<T> = { data: T } | { error: unknown };
const column = 'whitespace-nowrap px-3 py-2';

function ConfigurationTabs({ active }: { active: 'registry' | 'web-search' }) {
  const { t } = useI18n();
  return (
    <nav aria-label={t('nav.modelConfig')} className="mb-6 flex gap-4 border-b border-border text-sm">
      {([{ id: 'registry', label: t('nav.modelRegistry') }, { id: 'web-search', label: t('nav.webSearch') }] as const).map(({ id, label }) => (
        <Link key={id} href={`/modelconfig/${id}`} aria-current={id === active ? 'page' : undefined}
          className="border-b-2 border-transparent px-2 py-2 text-foreground-muted hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-primary">
          {label}
        </Link>
      ))}
    </nav>
  );
}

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

function useModelSettings(projectId: string) {
  const [result, setResult] = useState<Result<ModelSettings>>();
  useEffect(() => {
    const controller = new AbortController();
    api.getSettings(projectId, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ data }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [projectId]);
  return [result, setResult] as const;
}

type ConnectionCheck =
  | { state: 'checking' | 'cancelled' }
  | { state: 'success'; elapsedMs: number }
  | { state: 'failed'; failure: unknown };

function RegisteredModels({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [result, setResult] = useModelSettings(projectId);
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState('');
  const [editing, setEditing] = useState<{ model?: ModelSummary }>();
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
    setHealth(new Map(models.map(model => [model.id, { state: 'checking' }])));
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
    if (action === 'deleteModel' && !window.confirm(t('platform.modelConfiguration.removeModel', { name: model.name }))) return;
    setBusy(true);
    setFeedback('');
    setError(undefined);
    try {
      const next = await api.updateSettings(projectId, { action, configId: model.id });
      setResult({ data: next });
      setFeedback(action === 'activateModel' ? t('platform.modelConfiguration.defaultModelChanged') : t('platform.modelConfiguration.modelRemoved'));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const providers = [...new Set(configs.map(model => model.provider))].sort();
  const search = query.trim().toLowerCase();
  const entries = configs.filter(model =>
    (!provider || model.provider === provider) &&
    [model.name, model.model, model.provider].some(value => value?.toLowerCase().includes(search)),
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-64" value={query} onChange={event => setQuery(event.target.value)}
          placeholder={t('platform.modelConfiguration.searchByNameModelOrProvider')} aria-label={t('platform.modelConfiguration.searchRegisteredModels')} />
        <select className="rounded-md border border-border bg-background p-2 text-sm" aria-label={t('platform.modelConfiguration.filterByProvider')}
          value={provider} onChange={event => setProvider(event.target.value)}>
          <option value="">{t('platform.modelConfiguration.allProviders')}</option>
          {providers.map(item => <option key={item} value={item}>{item}</option>)}
        </select>
        <Button type="button" disabled={locked} onClick={() => { setEditing({}); setFeedback(''); }}>{t('platform.modelConfiguration.registeredModels')}</Button>
        <Button type="button" variant="outline" disabled={locked || configs.length === 0} onClick={() => void testModels(configs)}>{t('platform.modelConfiguration.checkAllConnections')}</Button>
        {testing && <Button type="button" variant="outline" onClick={() => {
          inflight.current?.abort();
          setTesting(false);
          setHealth(previous => new Map([...previous].map(([id, value]) => [id, value.state === 'checking' ? { state: 'cancelled' } : value])));
        }}>{t('platform.modelConfiguration.cancelConnectionChecks')}</Button>}
      </div>
      {feedback && <p role="status" className="text-sm">{feedback}</p>}
      {error !== undefined && <RequestError error={error} />}
      {editing && <RegisteredModelEditor key={editing.model?.id ?? 'new'} projectId={projectId} model={editing.model}
        close={() => setEditing(undefined)} finished={(data, message) => {
          setResult({ data });
          setFeedback(message);
          setEditing(undefined);
        }} />}
      {!entries.length ? <p className="text-sm text-foreground-muted">{t('platform.modelConfiguration.noMatchingModels')}</p> :
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-background-secondary">
              <tr>{[t('platform.modelConfiguration.configurationName'), t('platform.modelConfiguration.provider'), t('dashboard.model'), t('platform.modelConfiguration.credential'), t('platform.modelConfiguration.usageStatus'), t('platform.modelConfiguration.connectivity'), t('tracePage.columnActions')].map(label => <th scope="col" key={label} className={column}>{label}</th>)}</tr>
            </thead>
            <tbody>
              {entries.map(model => (
                <tr key={model.id} className="border-t border-border">
                  <td className={column}>{model.name}</td>
                  <td className={column}>{model.provider}</td>
                  <td className={column}>{model.model || '—'}</td>
                  <td className={column}>{model.credentialConfigured ? t('platform.modelConfiguration.configured') : t('platform.modelConfiguration.unconfigured')}</td>
                  <td className={column}>{model.id === activeConfigId ? t('platform.modelConfiguration.current') : t('config.controlFlow.optional')}</td>
                  <td className="max-w-md break-words px-3 py-2">{connectionStatus(model.id)}</td>
                  <td className={column}>
                    <div className="flex flex-wrap gap-1">
                      <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => setEditing({ model })}>{t('common.edit')}</Button>
                      <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => void testModels([model])}>{t('platform.modelConfiguration.testConnection')}</Button>
                      {model.id !== activeConfigId && <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => void updateModel('activateModel', model)}>{t('platform.modelConfiguration.setAsDefault')}</Button>}
                      <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => void updateModel('deleteModel', model)}>{t('platform.modelConfiguration.remove')}</Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
    </div>
  );
}

function PricingTable({ rows }: { rows: ModelPrice[] }) {
  const { localeTag, t } = useI18n();
  if (!rows.length) return <p className="text-sm text-foreground-muted">{t('platform.modelConfiguration.noPricingRecords')}</p>;

  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <table className="w-full text-left text-sm">
        <thead className="bg-background-secondary">
          <tr>
            {[t('platform.modelConfiguration.modelMatchingRule'), t('platform.modelConfiguration.input'), t('platform.modelConfiguration.output'), t('platform.modelConfiguration.cacheRead'), t('platform.modelConfiguration.cacheWrite'), t('platform.modelConfiguration.contextWindowTokens')].map(title =>
              <th key={title} scope="col" className={column}>{title}</th>,
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => <tr key={row.key} className="border-t border-border">
            <th scope="row" className={`${column} font-medium`}>{row.key}</th>
            <td className={column}>{row.inputTokenPrice}</td>
            <td className={column}>{row.outputTokenPrice}</td>
            <td className={column}>{row.cacheReadInputTokenPrice ?? '—'}</td>
            <td className={column}>{row.cacheCreationInputTokenPrice ?? '—'}</td>
            <td className={column}>{row.contextWindow?.toLocaleString(localeTag) ?? '—'}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  );
}

function Pricing() {
  const { t } = useI18n();
  const [result, setResult] = useState<Result<ModelPricing>>();
  const [editing, setEditing] = useState<{ suggestedModel?: string }>();
  const [saved, setSaved] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api.getPricing(controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ data }); },
      error => { if (!controller.signal.aborted) setResult({ error }); },
    );
    return () => controller.abort();
  }, [saved]);

  if (!result) return <p role="status" className="text-sm text-foreground-muted">{t('platform.modelConfiguration.loadingPricing')}</p>;
  if ('error' in result) return <RequestError error={result.error} />;

  const { currency, builtin, custom, observed, isAdmin } = result.data;
  const missing = observed.filter(item => !item.hasPricing);
  return (
    <div className="space-y-5">
      <p className="text-sm text-foreground-muted">{t('platform.modelConfiguration.pricingUnit') + ' '}{currency}{' ' + t('platform.modelConfiguration.millionTokens')}</p>
      <section className="space-y-2">
        <h3 className="text-sm font-medium">{t('platform.modelConfiguration.customPricing')}</h3>
        {saved > 0 && <p role="status" className="text-sm">{t('platform.modelConfiguration.customPricingSaved')}</p>}
        {editing ? (
          <ModelPricingEditor rows={custom} close={() => setEditing(undefined)} suggestedModel={editing.suggestedModel} done={() => { setEditing(undefined); setSaved(value => value + 1); }} />
        ) : <>
          {isAdmin && <Button type="button" size="sm" variant="outline" onClick={() => setEditing({})}>{t('platform.modelConfiguration.editCustomPricing')}</Button>}
          <PricingTable rows={custom} />
        </>}
      </section>
      <details className="space-y-2">
        <summary className="cursor-pointer text-sm font-medium">{t('platform.modelConfiguration.builtInPricingCount', { count: builtin.length })}</summary>
        <PricingTable rows={builtin} />
      </details>
      {observed.length > 0 && (
        <details className="space-y-2" open={missing.length > 0}>
          <summary className="cursor-pointer text-sm font-medium">{t('platform.modelConfiguration.observedPricingSummary', { count: observed.length, missing: missing.length })}</summary>
          <ul className="divide-y divide-border rounded-md border border-border">
            {observed.map(item => <li key={item.model} className="flex flex-wrap justify-between gap-2 px-3 py-2 text-sm">
              <span className="break-all">{item.model}</span>
              <div className="flex items-center gap-2">
                <span className="text-foreground-muted">{item.source === 'custom' ? t('platform.modelConfiguration.customPricing') : item.hasPricing ? t('platform.modelConfiguration.builtInPricing2') : t('platform.modelConfiguration.pricingMissing')}</span>
                {isAdmin && !item.hasPricing && <Button type="button" size="sm" variant="outline" disabled={!!editing}
                  onClick={() => setEditing({ suggestedModel: item.model })}>{t('platform.modelConfiguration.addPricing')}</Button>}
              </div>
            </li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

export function ModelRegistry({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  return <>
    <PageHeader title={t('nav.modelRegistry')} />
    <ConfigurationTabs active="registry" />
    <section className="space-y-3 pb-8" aria-label={t('platform.modelConfiguration.registeredModels')}><RegisteredModels projectId={projectId} /></section>
    <section className="space-y-3">
      <h2 className="font-semibold">{t('platform.modelConfiguration.modelPricing')}</h2>
      <Pricing />
    </section>
  </>;
}

function SearchForm({ projectId, settings, updated }: {
  projectId: string;
  settings: ModelSettings;
  updated: (settings: ModelSettings) => void;
}) {
  const { t } = useI18n();
  const [provider, setProvider] = useState(settings.searchProvider);
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  return (
    <form className="max-w-xl space-y-3 rounded-md border border-border p-4" onSubmit={async event => {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      setError(undefined);
      try {
        const key = apiKey.trim();
        const next = await api.updateSettings(projectId, {
          action: 'setSearch', provider,
          ...(provider === 'none' ? { apiKey: null } : key ? { apiKey: key } : {}),
        });
        setApiKey('');
        updated(next);
      } catch (failure) {
        setError(failure);
      } finally {
        setSaving(false);
      }
    }}>
      <label className="space-y-1 text-sm">
        <span>{t('platform.modelConfiguration.searchProvider')}</span>
        <select value={provider} disabled={saving} className="block h-9 w-full rounded-md border border-border bg-background px-2"
          onChange={event => setProvider(event.target.value === 'tavily' ? 'tavily' : 'none')}>
          <option value="none">{t('common.close')}</option><option value="tavily">Tavily</option>
        </select>
      </label>
      {provider === 'tavily' && (
        <label className="block space-y-1 text-sm">
          <span>Tavily API Key</span>
          <Input type="password" autoComplete="new-password" value={apiKey} disabled={saving} maxLength={16384}
            onChange={event => setApiKey(event.target.value)} placeholder={settings.searchCredentialConfigured ? t('platform.modelConfiguration.configuredLeaveBlankToKeep') : t('platform.modelConfiguration.enterSearchCredentials')} />
        </label>
      )}
      <Button type="submit" disabled={saving}>{t('platform.modelConfiguration.saveWebSearchSettings')}</Button>
      {error !== undefined && <RequestError error={error} />}
    </form>
  );
}

export function WebSearchSettings({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [result, setResult] = useModelSettings(projectId);
  const [saved, setSaved] = useState(0);
  return <>
    <PageHeader title={t('nav.webSearch')} description={t('platform.modelConfiguration.configureWebSearchForSkillGeneration')} />
    <ConfigurationTabs active="web-search" />
    {saved > 0 && <p role="status" className="mb-2 text-sm">{t('platform.modelConfiguration.savedTheseSettingsApplyToTheNextSkill')}</p>}
    {!result ? <p role="status" className="text-sm text-foreground-muted">{t('platform.modelConfiguration.loadingWebSearchSettings')}</p> :
      'error' in result ? <RequestError error={result.error} /> :
      <SearchForm key={saved} projectId={projectId} settings={result.data} updated={data => {
        setResult({ data });
        setSaved(value => value + 1);
      }} />}
  </>;
}

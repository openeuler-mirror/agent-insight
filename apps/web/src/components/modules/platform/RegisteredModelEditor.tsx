'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createModelConfigClient, type ModelConnectionInput, type ModelProtocol, type ModelSettings, type ModelSummary } from '@/lib/api/modules/foundation/model-config/model-config';
import { LLM_PROVIDERS, resolveCatalogProvider, type LlmProvider } from '@/lib/modules/platform/model-provider-catalog';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { ModelProviderLogo } from './ModelProviderLogo';

const api = createModelConfigClient();
const providerOptions = [
  { id: 'deepseek-official', label: 'DeepSeek (Official)' },
  { id: 'siliconflow', label: 'SiliconFlow' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'custom', label: 'Custom' },
];
const invalid = (message: string) => new Error(`${message} · WEB_INVALID_MODEL_CONFIG`);
const reservedHeaders = new Set(['__proto__', 'constructor', 'prototype', 'host', 'content-length', 'connection', 'transfer-encoding']);

function customHeaders(t: Translate, names: FormDataEntryValue[], values: FormDataEntryValue[]): Record<string, string> {
  const seen = new Set<string>();
  return Object.fromEntries(names.map((entry, index) => {
    const name = String(entry).trim();
    const value = String(values[index] ?? '').trim();
    const lower = name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || seen.has(lower) || reservedHeaders.has(lower) ||
        !value || /[\x00-\x1f\x7f]/.test(value)) {
      throw invalid(t('platform.registeredModelEditor.checkTheCustomHeaderNamesAndValues'));
    }
    seen.add(lower);
    return [name, value];
  }));
}

export function RegisteredModelEditor({ projectId, model, preset, finished, close, reselect }: {
  projectId: string;
  model?: ModelSummary;
  preset?: LlmProvider;
  finished: (settings: ModelSettings, name: string, test: { elapsedMs: number; timeoutMs: number }) => void;
  close: (options?: { latest?: ModelSettings; refresh?: true }) => void;
  reselect?: () => void;
}) {
  const { t } = useI18n();
  const [provider, setProvider] = useState(model?.provider ?? (preset && providerOptions.some(option => option.id === preset.id) ? preset.id : 'custom'));
  const [pickedProvider, setPickedProvider] = useState(preset);
  const [protocol, setProtocol] = useState<ModelProtocol>(model?.protocol ?? (preset?.id === 'anthropic' ? 'anthropic' : 'openai-compatible'));
  const [baseUrl, setBaseUrl] = useState(model?.baseUrl ?? preset?.baseUrl ?? '');
  const [modelName, setModelName] = useState(model?.model ?? preset?.defaultModel ?? '');
  const isAzure = resolveCatalogProvider(provider, baseUrl)?.id === 'azure-openai';
  const modelPreset = pickedProvider?.id === 'azure-openai' && !isAzure ? undefined : pickedProvider;
  const options = providerOptions.some(option => option.id === provider) ? providerOptions : [...providerOptions, { id: provider, label: provider }];
  const [clearKey, setClearKey] = useState(false);
  const [clearHeaders, setClearHeaders] = useState(false);
  const destination = baseUrl.trim();
  const changesConnection = !!model && (
    provider !== model.provider || protocol !== (model.protocol ?? 'openai-compatible') ||
    (destination !== '' && (!URL.canParse(destination) || new URL(destination).href !== model.baseUrl))
  );
  const existingCredentials = changesConnection ? undefined : model;
  const savedApiKey = existingCredentials?.apiKeyConfigured === true;
  const headerCount = existingCredentials?.customHeaderCount;
  const canClearApiKey = existingCredentials?.apiKeyConfigured ?? existingCredentials?.credentialConfigured ?? false;
  const canClearHeaders = headerCount === undefined ? existingCredentials?.credentialConfigured : headerCount > 0;
  const removingApiKey = canClearApiKey && clearKey;
  const removingHeaders = canClearHeaders && clearHeaders;
  const [headerRows, setHeaderRows] = useState<{ id: number; name: string }[]>([]);
  const nextHeaderRow = useRef(0);
  const [phase, setPhase] = useState<'test' | 'save' | 'refresh'>();
  const [saveUnconfirmed, setSaveUnconfirmed] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  const inflight = useRef<AbortController>(null);
  useEffect(() => () => inflight.current?.abort(), []);
  const unconfirmedMessage = t('platform.registeredModelEditor.saveUnconfirmed');

  function settleRequest(controller: AbortController) {
    if (inflight.current !== controller) return;
    inflight.current = null;
    if (!controller.signal.aborted) setPhase(undefined);
  }

  async function returnToList() {
    if (inflight.current) return;
    if (!saveUnconfirmed) {
      close();
      return;
    }
    const controller = new AbortController();
    inflight.current = controller;
    setPhase('refresh');
    try {
      const latest = await api.getRegistry(projectId, controller.signal);
      if (!controller.signal.aborted) close({ latest });
    } catch (failure) {
      if (!controller.signal.aborted) setFeedback({ message: unconfirmedMessage + ' ' + errorMessage(failure), error: true });
    } finally {
      settleRequest(controller);
    }
  }

  function changeProvider(id: string) {
    const next = LLM_PROVIDERS.find(option => option.id === id);
    setProvider(id);
    setPickedProvider(undefined);
    setProtocol(id === 'anthropic' ? 'anthropic' : 'openai-compatible');
    if (next?.baseUrl) setBaseUrl(next.baseUrl);
    if (next?.defaultModel) setModelName(next.defaultModel);
  }

  async function submit(element: HTMLFormElement) {
    if (inflight.current || saveUnconfirmed) return;
    const form = new FormData(element);
    const value = (key: string) => String(form.get(key) ?? '').trim();
    const controller = new AbortController();
    inflight.current = controller;
    let saving = false;
    setFeedback(undefined);
    try {
      const name = value('name');
      const modelId = value('model');
      if (!name || !modelId) throw invalid(t('platform.registeredModelEditor.enterAConfigurationNameAndAModelName'));
      const baseUrl = value('baseUrl');
      if (baseUrl) {
        const url = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
        if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
          throw invalid(t('platform.registeredModelEditor.enterAValidHttpSServiceUrlWithout'));
        }
      } else if (!model && provider === 'custom') throw invalid(t('platform.registeredModelEditor.aServiceUrlIsRequiredForACustom'));
      const seconds = Number(value('timeout'));
      if (!Number.isInteger(seconds) || seconds < 10 || seconds > 300) throw invalid(t('platform.registeredModelEditor.theConnectionTestTimeoutMustBeBetween10'));
      const config: ModelConnectionInput = { provider, protocol, model: modelId, testTimeoutMs: seconds * 1000 };
      if (provider === 'custom' && value('maxTokens')) {
        const maxTokens = Number(value('maxTokens'));
        if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 32768) {
          throw invalid(t('platform.registeredModelEditor.invalidMaxTokens'));
        }
        config.maxTokens = maxTokens;
      }
      if (baseUrl) config.baseUrl = baseUrl;
      const apiKey = value('apiKey');
      const headerNames = form.getAll('headerName');
      if (removingApiKey || apiKey || changesConnection) config.apiKey = removingApiKey ? null : apiKey || null;
      if (removingHeaders || headerNames.length > 0 || changesConnection) {
        config.headers = removingHeaders || !headerNames.length ? null : customHeaders(t, headerNames, form.getAll('headerValue'));
      }
      setPhase('test');
      const test = await api.testModel(projectId, { ...(model ? { configId: model.id } : {}), config }, controller.signal);
      if (controller.signal.aborted) return;
      saving = true;
      setPhase('save');
      const settings = await api.updateSettings(projectId, {
        action: 'saveModel', ...(model ? { configId: model.id } : {}), config: { ...config, name },
      }, controller.signal);
      if (!controller.signal.aborted) finished(settings, name, test);
    } catch (failure) {
      if (controller.signal.aborted) return;
      const rejected = failure instanceof ApiRequestError && failure.status >= 400 && failure.status < 500 && failure.status !== 408;
      const unconfirmed = saving && !rejected;
      setSaveUnconfirmed(unconfirmed);
      setFeedback({ message: unconfirmed ? unconfirmedMessage : errorMessage(failure), error: true });
    } finally {
      settleRequest(controller);
    }
  }

  return (
    <form method="post" className="space-y-[18px] rounded-xl border border-border bg-card px-4 py-[22px] sm:px-[26px]" onSubmit={event => { event.preventDefault(); void submit(event.currentTarget); }}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {modelPreset && <ModelProviderLogo key={modelPreset.id} slug={modelPreset.logoSlug} initials={modelPreset.initials} size={40} radius={10} />}
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold tracking-[-0.01em]">{model ? t('platform.registeredModelEditor.editModel') : modelPreset?.label ?? t('platform.modelRegistry.newModel')}</h3>
            <p className="mt-[3px] text-xs text-foreground-muted">{modelPreset?.note ?? t('platform.registeredModelEditor.testBeforeSaving')}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {reselect && <Button type="button" size="sm" variant="ghost" disabled={phase !== undefined || saveUnconfirmed} onClick={reselect}>
            {t('platform.registeredModelEditor.chooseOtherProvider')}
          </Button>}
          <Button type="button" size="sm" variant="ghost" disabled={phase !== undefined} onClick={() => void returnToList()}>{t('platform.providerPicker.back')}</Button>
        </div>
      </header>
      <fieldset disabled={phase !== undefined} className="grid min-w-0 gap-x-[18px] gap-y-3.5 sm:grid-cols-2">
        <legend className="sr-only">{t('platform.registeredModelEditor.modelConnectionSettings')}</legend>
        <label className="space-y-1 text-sm"><span>{t('platform.modelConfiguration.configurationName')}</span>
          <Input name="name" defaultValue={model?.name ?? preset?.label} placeholder={t('platform.registeredModelEditor.nameExample')} required maxLength={120} />
        </label>
        <label className="space-y-1 text-sm">
          <span>{t('platform.modelConfiguration.provider')}</span>
          <select aria-label={t('platform.modelConfiguration.provider')} value={provider} className="block h-9 w-full rounded-md border border-border bg-background px-2"
            onChange={event => changeProvider(event.target.value)}>
            {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span>Base URL</span>
          <Input name="baseUrl" type="url" value={baseUrl} onChange={event => setBaseUrl(event.target.value.replace(/\/chat\/completions\/?$/, ''))}
            placeholder={model ? t('platform.registeredModelEditor.leaveBlankToUseTheSavedUrl') : 'https://api.deepseek.com'} maxLength={2000} />
        </label>
        <div className="space-y-2">
          <label className="block space-y-1 text-sm"><span>{t(isAzure ? 'platform.registeredModelEditor.deploymentName' : 'platform.registeredModelEditor.modelName')}</span>
            <Input name="model" value={modelName} onChange={event => setModelName(event.target.value)}
              placeholder={isAzure ? 'my-model-deployment' : 'deepseek-v4-flash / gpt-4o / ...'} required maxLength={200} />
          </label>
          {!!modelPreset?.suggestedModels.length && <div className="flex flex-wrap gap-[5px]">
            {modelPreset.suggestedModels.slice(0, 6).map(id => <button type="button" key={id}
              className="rounded-full border border-border bg-background-secondary px-2.5 py-[3px] font-mono text-[11px] leading-normal text-foreground-secondary hover:border-primary aria-pressed:border-primary-subtle-border aria-pressed:bg-primary-subtle aria-pressed:text-primary"
              aria-pressed={modelName === id} onClick={() => setModelName(id)}>{id}</button>)}
          </div>}
        </div>
        <div className="space-y-2 sm:col-span-2">
          <label className="block space-y-1 text-sm"><span>{t('platform.registeredModelEditor.optionalApiKey')}</span>
            <Input name="apiKey" type="password" autoComplete="new-password" disabled={removingApiKey}
              className="font-mono" placeholder={savedApiKey && !removingApiKey ? '••••••••' : 'sk-…'} maxLength={16384} />
            {savedApiKey && !removingApiKey && <span className="block text-xs text-foreground-muted">
              {t('platform.registeredModelEditor.keepSavedApiKey')}
            </span>}
          </label>
          {modelPreset?.docsUrl && <a className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
            href={modelPreset.docsUrl} target="_blank" rel="noopener noreferrer">{t('platform.registeredModelEditor.obtainApiKey')}<ExternalLink size={12} /></a>}
          {canClearApiKey && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={clearKey} onChange={event => setClearKey(event.target.checked)} />{t('platform.registeredModelEditor.clearApiKey')}</label>}
        </div>
        <div className="space-y-2 sm:col-span-2">
          <p className="text-sm">{t('platform.registeredModelEditor.optionalHeaders')}</p>
          {headerCount !== undefined && headerCount > 0 && <p className="text-xs text-foreground-muted">
            {t('platform.modelRegistry.customHeaderCount', { count: headerCount })}
            {!removingHeaders && <> · {t('platform.registeredModelEditor.keepSavedHeaders')}</>}
          </p>}
          {headerRows.map(({ id, name }) => <div key={id} className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_auto] gap-2">
            <Input name="headerName" aria-label={t('platform.registeredModelEditor.headerName')} placeholder="Authorization"
              defaultValue={name} className="font-mono" disabled={removingHeaders} />
            <Input name="headerValue" aria-label={t('platform.registeredModelEditor.headerValue')} type="password" autoComplete="new-password"
              placeholder={t('platform.registeredModelEditor.headerValue')} className="font-mono" maxLength={16384} disabled={removingHeaders} />
            <Button type="button" size="icon" variant="ghost" className="text-error" aria-label={t('platform.registeredModelEditor.removeHeader')} disabled={removingHeaders}
              onClick={() => setHeaderRows(rows => rows.filter(row => row.id !== id))}><Trash2 size={14} /></Button>
          </div>)}
          <Button type="button" size="sm" variant="outline" disabled={removingHeaders} onClick={event => {
            const form = event.currentTarget.form;
            if (!form) return;
            const names = new Set(new FormData(form).getAll('headerName').map(entry => String(entry).trim().toLowerCase()));
            let name = 'Authorization';
            for (let suffix = 2; names.has(name.toLowerCase()); suffix++) name = `X-Custom-Header-${suffix}`;
            const id = nextHeaderRow.current++;
            setHeaderRows(rows => [...rows, { id, name }]);
          }}><Plus size={14} />{t('platform.registeredModelEditor.addHeader')}</Button>
          <p className="text-xs text-foreground-muted">{t('platform.registeredModelEditor.headerHelp')}</p>
          {canClearHeaders && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={clearHeaders} onChange={event => setClearHeaders(event.target.checked)} />{t('platform.registeredModelEditor.clearCustomHeaders')}</label>}
        </div>
        <details className="sm:col-span-2">
          <summary className="cursor-pointer text-sm text-foreground-secondary">{t('platform.registeredModelEditor.advancedSettings')}</summary>
          <div className="mt-3 grid gap-3">
            <label className="space-y-1 text-sm">
              <span>{t('platform.registeredModelEditor.apiProtocol')}</span>
              <select value={protocol} className="block h-9 w-full rounded-md border border-border bg-background px-2"
                onChange={event => setProtocol(event.target.value as ModelProtocol)}>
                <option value="openai-compatible">{t('platform.registeredModelEditor.openaiCompatible')}</option><option value="anthropic">Anthropic Messages</option>
              </select>
              <span className="block text-xs text-foreground-muted">{t('platform.registeredModelEditor.protocolHelp')}</span>
            </label>
            {provider === 'custom' && <label className="space-y-1 text-sm">
              <span>{t('platform.registeredModelEditor.maxTokens')}</span>
              <Input name="maxTokens" type="number" min={1} max={32768} step={1} defaultValue={model?.maxTokens}
                placeholder={protocol === 'anthropic' ? '16384' : t('platform.registeredModelEditor.providerDefault')}
                onInvalid={event => { const advanced = event.currentTarget.closest('details'); if (advanced) advanced.open = true; }} />
              <span className="block text-xs text-foreground-muted">{t('platform.registeredModelEditor.maxTokensHelp')}</span>
            </label>}
            <label className="space-y-1 text-sm">
              <span>{t('platform.registeredModelEditor.connectionTestTimeoutSeconds')}</span>
              <Input name="timeout" type="number" min={10} max={300} defaultValue={Math.round((model?.testTimeoutMs ?? 60000) / 1000)} required
                onInvalid={event => { const advanced = event.currentTarget.closest('details'); if (advanced) advanced.open = true; }} />
              <span className="block text-xs text-foreground-muted">{t('platform.registeredModelEditor.timeoutHelp')}</span>
            </label>
          </div>
        </details>
      </fieldset>
      {existingCredentials?.credentialConfigured && (existingCredentials.apiKeyConfigured === undefined || headerCount === undefined) &&
        <p className="text-xs text-foreground-muted">{t('platform.registeredModelEditor.leaveBlankToKeepSavedCredentials')}</p>}
      {model && <p className="text-xs text-foreground-muted">{t('platform.registeredModelEditor.whenChangingTheProviderServiceUrlOrProtocol')}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {phase === 'test' && <Button type="button" variant="outline" onClick={() => {
          const controller = inflight.current;
          inflight.current = null;
          controller?.abort();
          setPhase(undefined);
          setFeedback({ message: t('platform.registeredModelEditor.connectionTestCancelled') });
        }}>{t('platform.registeredModelEditor.cancelTest')}</Button>}
        <Button type="button" variant="outline" disabled={phase !== undefined}
          onClick={() => close(saveUnconfirmed ? { refresh: true } : undefined)}>{t('common.cancel')}</Button>
        <Button type="submit" disabled={phase !== undefined || saveUnconfirmed}>{t('platform.registeredModelEditor.testAndSave')}</Button>
      </div>
      {phase && <p role="status" className="text-sm text-foreground-muted">{t(phase === 'test' ? 'platform.registeredModelEditor.testingConnection'
        : phase === 'save' ? 'platform.registeredModelEditor.saving' : 'platform.modelConfiguration.loadingRegisteredModels')}</p>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'break-words text-sm text-error' : 'text-sm'}>{feedback.message}</p>}
    </form>
  );
}

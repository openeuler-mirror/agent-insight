'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createModelConfigClient, type ModelConnectionInput, type ModelProtocol, type ModelSettings, type ModelSummary } from '@/lib/api/model-config';
import { LLM_PROVIDERS, type LlmProvider } from '@/lib/model-provider-catalog';
import { errorMessage } from '@/lib/api/observation';

const api = createModelConfigClient();
const providers = ['deepseek-official', 'openai', 'anthropic', 'siliconflow', 'custom'];
const invalid = (message: string) => new Error(`${message} · WEB_INVALID_MODEL_CONFIG`);
const reservedHeaders = new Set(['__proto__', 'constructor', 'prototype', 'host', 'content-length', 'connection', 'transfer-encoding']);

function customHeaders(t: Translate, raw: string): Record<string, string> {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw invalid(t('platform.registeredModelEditor.requestHeadersMustBeAJsonObject')); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid(t('platform.registeredModelEditor.requestHeadersMustBeAJsonObject'));
  const seen = new Set<string>();
  return Object.fromEntries(Object.entries(parsed).map(([name, value]) => {
    const lower = name.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || seen.has(lower) || reservedHeaders.has(lower) ||
        typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value)) {
      throw invalid(t('platform.registeredModelEditor.checkTheCustomHeaderNamesAndValues'));
    }
    seen.add(lower);
    return [name, value];
  }));
}

export function RegisteredModelEditor({ projectId, model, preset, finished, close }: {
  projectId: string;
  model?: ModelSummary;
  preset?: LlmProvider;
  finished: (settings: ModelSettings, status: string) => void;
  close: () => void;
}) {
  const { t } = useI18n();
  const [provider, setProvider] = useState(model?.provider ?? (preset && providers.includes(preset.id) ? preset.id : 'custom'));
  const [protocol, setProtocol] = useState<ModelProtocol>(model?.protocol ?? (preset?.id === 'anthropic' ? 'anthropic' : 'openai-compatible'));
  const modelPreset = preset ?? LLM_PROVIDERS.find(item => item.id === model?.provider && item.id !== 'custom');
  const [modelName, setModelName] = useState(model?.model ?? modelPreset?.defaultModel ?? '');
  const [clearKey, setClearKey] = useState(false);
  const [clearHeaders, setClearHeaders] = useState(false);
  const [phase, setPhase] = useState<'test' | 'save'>();
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  const inflight = useRef<AbortController>(null);
  useEffect(() => () => inflight.current?.abort(), []);

  async function submit(element: HTMLFormElement, save: boolean) {
    if (inflight.current) return;
    const form = new FormData(element);
    const value = (key: string) => String(form.get(key) ?? '').trim();
    const controller = new AbortController();
    inflight.current = controller;
    setFeedback(undefined);
    try {
      const name = value('name');
      const modelId = value('model');
      if (!name || !modelId) throw invalid(t('platform.registeredModelEditor.enterAConfigurationNameAndAModelName'));
      const baseUrl = value('baseUrl');
      if (baseUrl) {
        const url = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
        if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) {
          throw invalid(t('platform.registeredModelEditor.enterAValidHttpSServiceUrlWithout'));
        }
      } else if (!model && provider === 'custom') throw invalid(t('platform.registeredModelEditor.aServiceUrlIsRequiredForACustom'));
      const seconds = Number(value('timeout'));
      if (!Number.isInteger(seconds) || seconds < 10 || seconds > 300) throw invalid(t('platform.registeredModelEditor.theConnectionTestTimeoutMustBeBetween10'));
      const config: ModelConnectionInput = { provider, protocol, model: modelId, testTimeoutMs: seconds * 1000 };
      if (baseUrl) config.baseUrl = baseUrl;
      const changedDestination = model && ((baseUrl && new URL(baseUrl).toString() !== model.baseUrl) || provider !== model.provider || protocol !== (model.protocol ?? 'openai-compatible'));
      const apiKey = value('apiKey');
      const headers = value('headers');
      if (clearKey || apiKey || changedDestination) config.apiKey = clearKey ? null : apiKey || null;
      if (clearHeaders || headers || changedDestination) config.headers = clearHeaders || !headers ? null : customHeaders(t, headers);
      setPhase('test');
      const test = await api.testModel(projectId, { ...(model ? { configId: model.id } : {}), config }, controller.signal);
      if (controller.signal.aborted) return;
      if (!save) {
        setFeedback({ message: t('platform.modelConfiguration.connectionSuccessfulMs', { elapsedMs: test.elapsedMs }) });
        return;
      }
      setPhase('save');
      const settings = await api.updateSettings(projectId, {
        action: 'saveModel', ...(model ? { configId: model.id } : {}), config: { ...config, name },
      }, controller.signal);
      if (!controller.signal.aborted) finished(settings, t('platform.registeredModelEditor.modelConfigurationSavedConnectionTestTookMs', { elapsedMs: test.elapsedMs }));
    } catch (failure) {
      if (!controller.signal.aborted) setFeedback({ message: errorMessage(failure), error: true });
    } finally {
      inflight.current = null;
      if (!controller.signal.aborted) setPhase(undefined);
    }
  }

  return (
    <form method="post" className="space-y-4 rounded-md border border-border p-4" onSubmit={event => { event.preventDefault(); void submit(event.currentTarget, true); }}>
      <h3 className="font-medium">{model ? t('platform.registeredModelEditor.editModel') : t('platform.modelConfiguration.registeredModels')}</h3>
      <fieldset disabled={phase !== undefined} className="grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">{t('platform.registeredModelEditor.modelConnectionSettings')}</legend>
        <label className="space-y-1 text-sm"><span>{t('platform.modelConfiguration.configurationName')}</span><Input name="name" defaultValue={model?.name ?? (modelPreset?.id === 'custom' ? '' : modelPreset?.label)} required maxLength={120} /></label>
        <label className="space-y-1 text-sm">
          <span>{t('platform.modelConfiguration.provider')}</span>
          <select value={provider} className="block h-9 w-full rounded-md border border-border bg-background px-2"
            onChange={event => {
              setProvider(event.target.value);
              setProtocol(event.target.value === 'anthropic' ? 'anthropic' : 'openai-compatible');
            }}>
            {[...new Set([...providers, provider])].map(item => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-sm"><span>{t('platform.registeredModelEditor.modelName')}</span><Input name="model" value={modelName} onChange={event => setModelName(event.target.value)} required maxLength={200} /></label>
        <label className="space-y-1 text-sm"><span>{t('platform.registeredModelEditor.serviceUrl')}</span>
          <Input name="baseUrl" type="url" defaultValue={model ? undefined : modelPreset?.baseUrl} placeholder={model ? model.baseUrl ?? t('platform.registeredModelEditor.leaveBlankToUseTheSavedUrl') : t('platform.registeredModelEditor.defaultProviderUrlOrCustomUrl')} maxLength={2000} />
        </label>
        <label className="space-y-1 text-sm">
          <span>{t('platform.registeredModelEditor.apiProtocol')}</span>
          <select value={protocol} className="block h-9 w-full rounded-md border border-border bg-background px-2"
            onChange={event => setProtocol(event.target.value as ModelProtocol)}>
            <option value="openai-compatible">{t('platform.registeredModelEditor.openaiCompatible')}</option><option value="anthropic">Anthropic</option>
          </select>
        </label>
        <label className="space-y-1 text-sm"><span>{t('platform.registeredModelEditor.connectionTestTimeoutSeconds')}</span>
          <Input name="timeout" type="number" min={10} max={300} defaultValue={Math.round((model?.testTimeoutMs ?? 30000) / 1000)} required />
        </label>
        <label className="space-y-1 text-sm"><span>API Key</span>
          <Input name="apiKey" type="password" autoComplete="new-password" disabled={clearKey}
            placeholder={model?.credentialConfigured ? t('platform.modelConfiguration.configuredLeaveBlankToKeep') : t('config.controlFlow.optional')} maxLength={16384} />
        </label>
        <label className="space-y-1 text-sm"><span>{t('platform.registeredModelEditor.customRequestHeadersJson')}</span>
          <Input name="headers" type="password" autoComplete="new-password" disabled={clearHeaders}
            placeholder={model ? t('platform.registeredModelEditor.leaveBlankToKeepSavedHeaders') : t('config.controlFlow.optional')} maxLength={32768} />
        </label>
        {!!modelPreset?.suggestedModels.length && <div className="space-y-2 sm:col-span-2">
          <p className="text-xs text-foreground-muted">{t('platform.providerPicker.suggestions')}</p>
          <div className="flex flex-wrap gap-1.5">
            {modelPreset.suggestedModels.map(id => <Button type="button" key={id} size="sm"
              variant={modelName === id ? 'default' : 'outline'} aria-pressed={modelName === id} onClick={() => setModelName(id)}>{id}</Button>)}
          </div>
        </div>}
        {modelPreset?.docsUrl && <a className="text-xs text-primary hover:underline sm:col-span-2"
          href={modelPreset.docsUrl} target="_blank" rel="noopener noreferrer">{t('platform.webSearch.documentation')}</a>}
        {model && <>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={clearKey} onChange={event => setClearKey(event.target.checked)} />{t('platform.registeredModelEditor.clearApiKey')}</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={clearHeaders} onChange={event => setClearHeaders(event.target.checked)} />{t('platform.registeredModelEditor.clearCustomHeaders')}</label>
        </>}
      </fieldset>
      {model && <p className="text-xs text-foreground-muted">{t('platform.registeredModelEditor.whenChangingTheProviderServiceUrlOrProtocol')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={phase !== undefined} onClick={event => {
          const form = event.currentTarget.form;
          if (form?.reportValidity()) void submit(form, false);
        }}>{t('platform.modelConfiguration.testConnection')}</Button>
        <Button type="submit" disabled={phase !== undefined}>{t('platform.registeredModelEditor.testAndSave')}</Button>
        {phase === 'test' ? <Button type="button" variant="outline" onClick={() => {
          inflight.current?.abort();
          setPhase(undefined);
          setFeedback({ message: t('platform.registeredModelEditor.connectionTestCancelled') });
        }}>{t('platform.registeredModelEditor.cancelTest')}</Button> :
          <Button type="button" variant="outline" disabled={phase === 'save'} onClick={close}>{t('common.cancel')}</Button>}
      </div>
      {phase && <p role="status" className="text-sm text-foreground-muted">{phase === 'test' ? t('platform.registeredModelEditor.testingConnection') : t('platform.registeredModelEditor.saving')}</p>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'break-words text-sm text-error' : 'text-sm'}>{feedback.message}</p>}
    </form>
  );
}

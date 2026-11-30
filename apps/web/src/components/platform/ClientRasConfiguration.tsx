'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { buildRasOverride, createClientRasConfigApi, rasDraft, type RasConfigSchema, type RasConfigView, type RasField, type RasValue } from '@/lib/api/client-ras-config';
import type { PlatformClient } from '@/lib/api/platform-clients';

const api = createClientRasConfigApi();
const progress = new Set(['sync_pending', 'sync_notified', 'pulling', 'written']);
const supported = new Set(['opencode', 'openjiuwen', 'xiaoo']);
const stateLabels = (t: Translate): Record<string, string> => ({
  sync_pending: t('platform.clientRasConfiguration.waitingForDeviceHeartbeat'),
  saved: t('platform.clientRasConfiguration.saved'), sync_notified: t('platform.clientRasConfiguration.clientNotified'), pulling: t('platform.clientRasConfiguration.clientRetrievingConfiguration'), written: t('platform.clientRasConfiguration.writtenToTheDevice'),
  ras_loaded: t('platform.clientRasConfiguration.rasConfigurationLoaded'), notify_failed: t('platform.clientRasConfiguration.notificationFailed'), pull_failed: t('platform.clientRasConfiguration.fetchFailed'),
  write_failed: t('platform.clientRasConfiguration.writeFailed'), load_failed: t('platform.clientRasConfiguration.loadFailed'), version_mismatch: t('platform.clientRasConfiguration.versionMismatch'),
});

function FieldInput({ field, value, change }: { field: RasField; value: RasValue; change: (value: RasValue) => void }) {
  const { t } = useI18n();
  if (field.type === 'boolean') return <input type="checkbox" checked={value === true} onChange={event => change(event.target.checked)} />;
  if (field.options?.length) return (
    <select className="h-9 w-full rounded-md border border-border bg-background px-2" value={String(value ?? '')}
      onChange={event => change(event.target.value)}>
      <option value="">{t('platform.clientRasConfiguration.selectAnOption')}</option>
      {field.options.map(option => <option key={option} value={option}>{option}</option>)}
    </select>
  );
  const type = field.format === 'http-url' ? 'url' : field.type === 'integer' || field.type === 'number' ? 'number' : 'text';
  return <Input type={type} value={String(value ?? '')} min={field.min} max={field.max}
    step={field.type === 'number' ? 'any' : undefined} onChange={event => change(event.target.value)} />;
}

function ConfigEditor({ clientId, platform }: { clientId: string; platform: string }) {
  const { t, locale } = useI18n();
  const [schema, setSchema] = useState<RasConfigSchema>();
  const [view, setView] = useState<RasConfigView>();
  const [draft, setDraft] = useState<Record<string, RasValue>>({});
  const [error, setError] = useState<unknown>();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    setView(undefined);
    setError(undefined);
    Promise.all([api.schema(platform, request.signal), api.read(clientId, platform, request.signal)]).then(
      ([nextSchema, nextView]) => {
        if (request.signal.aborted) return;
        setSchema(nextSchema);
        setView(nextView);
        setDraft(rasDraft(nextSchema, nextView.effectiveConfig));
      },
      failure => { if (!request.signal.aborted) setError(failure); },
    );
    return () => request.abort();
  }, [clientId, platform, reload]);

  const deliveryStatus = view?.delivery.status;
  const revision = view?.revision;
  useEffect(() => {
    if (busy || !deliveryStatus || !progress.has(deliveryStatus)) return;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const updated = await api.read(clientId, platform, request.signal);
        if (request.signal.aborted) return;
        if (updated.revision !== revision) {
          setError(new Error(t('platform.clientRasConfiguration.thisConfigurationChangedReloadItAndTryAgain')));
          return;
        }
        setView(previous => previous?.revision === updated.revision ? { ...previous, delivery: updated.delivery } : previous);
        timer = setTimeout(refresh, 3000);
      } catch (failure) {
        if (!request.signal.aborted) setError(failure);
      }
    }
    timer = setTimeout(refresh, 3000);
    return () => { request.abort(); clearTimeout(timer); };
  }, [busy, clientId, platform, deliveryStatus, revision]);

  const changes = schema ? buildRasOverride(schema, draft) : undefined;
  const invalidFields = new Map(changes?.errors.map(item => [item.key, item.message]));

  function fieldLabel(field: RasField) {
    if (field.key.startsWith('detectors.')) {
      const key = 'platform.clientRasConfiguration.detector.' + field.key.split('.').at(-1);
      const label = t(key);
      if (label !== key) return label;
    }
    return locale === 'zh' ? field.labelZh ?? field.label : field.label;
  }

  async function mutate(action: 'save' | 'publish' | 'sync' | 'reset') {
    if (!view || !schema || !changes || busy) return;
    if (action === 'reset' && !window.confirm(t('platform.clientRasConfiguration.restoreDefaultsForThisClientAndPlatformClient'))) return;
    setBusy(true);
    setStatus('');
    setError(undefined);
    try {
      const result = action === 'reset' ? await api.reset(clientId, platform, view.revision)
        : action === 'sync' ? await api.sync(clientId, platform)
        : await api.save(clientId, platform, { expectedRevision: view.revision, overrideDiff: changes.diff, sync: action === 'publish' });
      setStatus(result.sync?.error ? t('platform.clientRasConfiguration.savedButSyncFailed', { code: result.sync.error.code, message: result.sync.error.message })
        : action === 'reset' ? t('platform.clientRasConfiguration.platformDefaultsRestored')
        : result.status === 'sync_pending' ? '' : stateLabels(t)[result.status] ?? result.status);
      const next = await api.read(clientId, platform);
      setView(next);
      setDraft(rasDraft(schema, next.effectiveConfig));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {error !== undefined && <p role="alert" className="break-words text-sm text-error">
        {errorMessage(error)}
        {error instanceof ApiRequestError && error.status === 409 && t('platform.clientRasConfiguration.reloadTheConfigurationBeforeEditing')}
      </p>}
      {status && <p role="status" className="text-sm text-foreground">{status}</p>}
      {!view && error === undefined && <p role="status" className="text-sm text-foreground-muted">{t('platform.clientRasConfiguration.loadingRasConfiguration')}</p>}
      {view && schema && (
        <>
          <dl className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <div className="flex gap-2"><dt>{t('platform.clientRasConfiguration.configurationVersion')}</dt><dd>{schema.configVersion}{' ' + t('platform.clientRasConfiguration.revision') + ' '}{view.revision}</dd></div>
            <div className="flex gap-2"><dt>{t('platform.clientRasConfiguration.syncStatus')}</dt><dd>{stateLabels(t)[view.delivery.status] ?? view.delivery.status}</dd></div>
          </dl>
          {view.delivery.error && <p role="status" className="break-words text-sm text-error">{view.delivery.error.code} · {view.delivery.error.message}</p>}
          <fieldset disabled={busy} className="space-y-4">
            <legend className="sr-only">{t('platform.clientRasConfiguration.rasConfigurationFields')}</legend>
            {schema.sections.map(section => (
              <section key={section.key} className="space-y-2 rounded-md border border-border p-3">
                <h3 className="text-sm font-semibold">{locale === 'zh' ? section.titleZh ?? section.title : section.title}</h3>
                {section.description && <p className="text-sm text-foreground-muted">{section.description}</p>}
                <div className="grid gap-3 sm:grid-cols-2">
                  {section.fields.map(field => (
                    <label key={field.key} className="space-y-1 text-sm">
                      <span className="block">{fieldLabel(field)} <small className="text-foreground-muted">{view.fieldSources[field.key] === 'client_override' ? t('platform.clientRasConfiguration.clientOverride') : t('platform.clientRasConfiguration.platformDefault')}</small></span>
                      <FieldInput field={field} value={draft[field.key] ?? null} change={value => setDraft(previous => ({ ...previous, [field.key]: value }))} />
                      {field.description && <span className="block text-xs text-foreground-muted">{field.description}</span>}
                      {invalidFields.has(field.key) && <span className="block text-xs text-error">{invalidFields.get(field.key)}</span>}
                    </label>
                  ))}
                </div>
              </section>
            ))}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || invalidFields.size > 0} onClick={() => void mutate('save')}>{t('platform.clientRasConfiguration.saveOnly')}</Button>
            <Button type="button" disabled={busy || invalidFields.size > 0} onClick={() => void mutate('publish')}>{t('platform.clientRasConfiguration.saveAndSync')}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void mutate('sync')}>{t('platform.clientRasConfiguration.syncSavedConfiguration')}</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void mutate('reset')}>{t('platform.clientRasConfiguration.restoreDefaults')}</Button>
          </div>
        </>
      )}
      <Button type="button" size="sm" variant="outline" disabled={busy || (!view && error === undefined)}
        onClick={() => setReload(value => value + 1)}>{t('platform.clientRasConfiguration.reloadConfiguration')}</Button>
    </div>
  );
}

export function ClientRasConfiguration({ device, close }: { device: PlatformClient; close: () => void }) {
  const { t } = useI18n();
  const platforms = device.platforms.length === 0 ? ['opencode'] :
    [...new Set(device.platforms.map(item => item.id).filter(id => supported.has(id)))];
  const [platform, setPlatform] = useState(platforms[0] ?? '');
  return (
    <section className="space-y-3 rounded-md border border-border p-4" aria-label={t('platform.clientRasConfiguration.clientRasConfiguration')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{device.name}{' ' + t('platform.clientRasConfiguration.rasConfiguration')}</h2>
        <Button type="button" variant="outline" size="sm" onClick={close}>{t('platform.clientRasConfiguration.closeConfiguration')}</Button>
      </div>
      {platform ? (
        <>
          <label className="flex items-center gap-3 text-sm">{t('nav.filterPlatform')}<select value={platform} className="h-9 rounded-md border border-border bg-background px-2" onChange={event => setPlatform(event.target.value)}>
              {platforms.map(item => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <ConfigEditor key={platform} clientId={device.id} platform={platform} />
        </>
      ) : <p className="text-sm text-foreground-muted">{t('platform.clientRasConfiguration.thisClientDidNotReportAFrameworkThat')}</p>}
    </section>
  );
}

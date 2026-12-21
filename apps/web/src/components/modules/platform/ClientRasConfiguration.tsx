'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { buildRasOverride, createClientRasConfigApi, rasDraft, type RasConfigSchema, type RasConfigView, type RasField, type RasValue } from '@/lib/api/modules/foundation/device-management/client-ras-config';
import type { PlatformClient } from '@/lib/api/modules/foundation/device-management/platform-clients';

const api = createClientRasConfigApi();
const progress = new Set(['sync_pending', 'sync_notified', 'pulling', 'written']);
const supported = new Set(['opencode', 'openjiuwen', 'xiaoo']);
const stateLabels = (t: Translate): Record<string, string> => ({
  sync_pending: t('platform.clientRasConfiguration.waitingForDeviceHeartbeat'),
  saved: t('platform.clientRasConfiguration.saved'), sync_notified: t('platform.clientRasConfiguration.clientNotified'), pulling: t('platform.clientRasConfiguration.clientRetrievingConfiguration'), written: t('platform.clientRasConfiguration.writtenToTheDevice'),
  ras_loaded: t('platform.clientRasConfiguration.rasConfigurationLoaded'), notify_failed: t('platform.clientRasConfiguration.notificationFailed'), pull_failed: t('platform.clientRasConfiguration.fetchFailed'),
  write_failed: t('platform.clientRasConfiguration.writeFailed'), load_failed: t('platform.clientRasConfiguration.loadFailed'), version_mismatch: t('platform.clientRasConfiguration.versionMismatch'),
});

const deliverySteps = ['saved', 'sync_notified', 'pulling', 'written', 'ras_loaded'] as const;
const failedSteps: Record<string, number> = {
  notify_failed: 1, pull_failed: 2, write_failed: 3, load_failed: 4, version_mismatch: 4,
};
const syncBadgeTone = {
  unsynced: 'border-border text-foreground-muted',
  pending: 'border-primary text-primary',
  published: 'border-primary text-primary',
  active: 'border-success text-success',
  failed: 'border-error-border text-error',
};

function syncBadgeKind(status: string) {
  if (failedSteps[status] !== undefined) return 'failed';
  if (status === 'ras_loaded') return 'active';
  if (status === 'written') return 'published';
  if (progress.has(status)) return 'pending';
  return 'unsynced';
}

function DeliveryProgress({ platform, delivery }: { platform: string; delivery: RasConfigView['delivery'] }) {
  const { t } = useI18n();
  const labels = [
    t('platform.clientRasConfiguration.stepSaved'),
    t('platform.clientRasConfiguration.stepNotified'),
    t('platform.clientRasConfiguration.stepPulling'),
    t('platform.clientRasConfiguration.stepWritten'),
    t('platform.clientRasConfiguration.rasConfigurationLoaded'),
  ];
  const failed = failedSteps[delivery.status];
  const current = failed ?? (delivery.status === 'sync_pending' ? 0 : deliverySteps.findIndex(step => step === delivery.status));
  const kind = syncBadgeKind(delivery.status);
  return <section className="space-y-2 rounded-[10px] border border-border p-3">
    <h3 className="font-semibold">{t('platform.clientRasConfiguration.syncProgress')} <span className="ml-1 font-normal text-foreground-muted">· {platform}</span></h3>
    <ol className="flex flex-wrap gap-1.5">
      {deliverySteps.map((step, index) => <li key={step} aria-current={current === index ? 'step' : undefined}
        className={`rounded-lg border px-2.5 py-1.5 text-xs ${current === index && failed !== undefined
          ? 'border-error-border bg-error-subtle text-error'
          : index === current ? 'border-primary bg-primary-subtle'
            : index < current ? 'border-border bg-primary-subtle' : 'border-border text-foreground-muted'}`}>
        {labels[index]}
      </li>)}
    </ol>
    {kind === 'failed' && <p role="status" className="break-words text-xs text-error">
      {delivery.error ? delivery.error.code + ' · ' + delivery.error.message : stateLabels(t)[delivery.status]}
    </p>}
    {kind === 'pending' && <p className="text-xs text-foreground-muted">{t('platform.clientRasConfiguration.pendingPullDescription')}</p>}
    {kind === 'published' && <p className="text-xs text-foreground-muted">{t('platform.clientRasConfiguration.publishedDescription')}</p>}
    <p className="text-xs text-foreground-muted">{t('platform.clientRasConfiguration.platformIsolationDescription')}</p>
  </section>;
}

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

function ConfigEditor({ clientId, platform, platforms, summaries, selectPlatform, remember }: {
  clientId: string;
  platform: string;
  platforms: string[];
  summaries: Record<string, RasConfigView>;
  selectPlatform: (platform: string) => void;
  remember: (view: RasConfigView) => void;
}) {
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
        remember(nextView);
        setDraft(rasDraft(nextSchema, nextView.effectiveConfig));
      },
      failure => { if (!request.signal.aborted) setError(failure); },
    );
    return () => request.abort();
  }, [clientId, platform, reload, remember]);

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
        remember(updated);
        setView(previous => previous?.revision === updated.revision ? { ...previous, delivery: updated.delivery } : previous);
        timer = setTimeout(refresh, 3000);
      } catch (failure) {
        if (!request.signal.aborted) setError(failure);
      }
    }
    timer = setTimeout(refresh, 3000);
    return () => { request.abort(); clearTimeout(timer); };
  }, [busy, clientId, platform, deliveryStatus, revision, remember, t]);

  const changes = schema ? buildRasOverride(schema, draft) : undefined;
  const current = schema && view && buildRasOverride(schema, rasDraft(schema, view.effectiveConfig));
  const dirty = current && changes && (changes.errors.length > 0 || JSON.stringify(current.diff) !== JSON.stringify(changes.diff));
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
      remember(next);
      setDraft(rasDraft(schema, next.effectiveConfig));
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-col lg:flex-1">
      <div className="mx-4 my-4 shrink-0 space-y-2.5 rounded-[10px] border border-border bg-background-secondary px-3 py-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-[13px]">
          <div>
            {t('platform.clientRasConfiguration.configurationSource', { platform })}
            {dirty && <span className="ml-2 text-xs text-primary">· {t('platform.clientRasConfiguration.unsavedChanges')}</span>}
          </div>
          {view && schema && <span className="text-xs text-foreground-muted">
            {t('platform.clientRasConfiguration.configurationVersion')} {schema.configVersion} {t('platform.clientRasConfiguration.revision')} {view.revision}
          </span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {platforms.map(item => {
            const summary = summaries[item];
            const count = summary && Object.values(summary.fieldSources).filter(source => source === 'client_override').length;
            const kind = summary && syncBadgeKind(summary.delivery.status);
            return <button type="button" key={item} aria-pressed={platform === item} onClick={() => selectPlatform(item)}
              title={t('platform.clientRasConfiguration.platformStatusTitle', { platform: item })}
              className="flex flex-wrap items-center gap-1.5 rounded-[10px] border border-border px-2.5 py-1.5 text-xs hover:bg-background aria-pressed:border-primary aria-pressed:bg-primary-subtle">
              <span className="font-semibold">{item}</span>
              {kind && <>
                <span className="rounded-full border border-border px-2 py-px">{count
                  ? t('platform.clientRasConfiguration.overriddenFields', { count })
                  : t('platform.clientRasConfiguration.noOverrides')}</span>
                <span className={`rounded-full border px-2 py-px ${syncBadgeTone[kind]}`}>
                  {t('platform.clientRasConfiguration.summary.' + kind)}
                </span>
              </>}
            </button>;
          })}
        </div>
      </div>
      <div className="min-h-0 space-y-3.5 px-4 pb-4 lg:flex-1 lg:overflow-y-auto">
        {!view && error === undefined && <p role="status" className="text-sm text-foreground-muted">{t('platform.clientRasConfiguration.loadingRasConfiguration')}</p>}
        {view && schema && (
          <>
            <fieldset disabled={busy} className="space-y-3.5">
              <legend className="sr-only">{t('platform.clientRasConfiguration.rasConfigurationFields')}</legend>
              {schema.sections.map(section => (
                <section key={section.key} className="space-y-2.5 rounded-[10px] border border-border p-3">
                  <h3 className="font-semibold">{locale === 'zh' ? section.titleZh ?? section.title : section.title}</h3>
                  {section.description && <p className="text-xs text-foreground-muted">{section.description}</p>}
                  <div className="grid gap-2.5">
                    {section.fields.map(field => (
                      <label key={field.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-[13px]">
                        <span className="min-w-0 break-words">
                          {fieldLabel(field)}
                          {field.required === false && <small className="ml-2 text-[11px] text-foreground-muted">{t('platform.clientRasConfiguration.optional')}</small>}
                          <small className="ml-2 text-[11px] text-foreground-muted">{view.fieldSources[field.key] === 'client_override'
                            ? t('platform.clientRasConfiguration.clientOverride') : t('platform.clientRasConfiguration.platformDefault')}</small>
                          {field.description && <span className="mt-1 block text-xs text-foreground-muted">{field.description}</span>}
                        </span>
                        <span className={field.type === 'string' || field.type === 'enum' ? 'w-[min(320px,35vw)]' : field.type === 'boolean' ? '' : 'w-[min(120px,30vw)]'}>
                          <FieldInput field={field} value={draft[field.key] ?? null} change={value => setDraft(previous => ({ ...previous, [field.key]: value }))} />
                          {invalidFields.has(field.key) && <span className="mt-1 block text-xs text-error">{invalidFields.get(field.key)}</span>}
                        </span>
                      </label>
                    ))}
                  </div>
                </section>
              ))}
            </fieldset>
            <DeliveryProgress platform={platform} delivery={view.delivery} />
          </>
        )}
      </div>
      <footer className="shrink-0 space-y-2 border-t border-border bg-card px-4 py-3">
        {error !== undefined && <p role="alert" className="break-words text-sm text-error">
          {errorMessage(error)}
          {error instanceof ApiRequestError && error.status === 409 && t('platform.clientRasConfiguration.reloadTheConfigurationBeforeEditing')}
        </p>}
        {status && <p role="status" className="text-sm text-foreground">{status}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" size="sm" variant="outline" className="mr-auto" disabled={busy || (!view && error === undefined)}
            onClick={() => setReload(value => value + 1)}>{t('platform.clientRasConfiguration.reloadConfiguration')}</Button>
          {view && schema && <>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void mutate('sync')}>{t('platform.clientRasConfiguration.syncSavedConfiguration')}</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void mutate('reset')}>{t('platform.clientRasConfiguration.restoreDefaults')}</Button>
            <Button type="button" size="sm" variant="outline" disabled={busy || invalidFields.size > 0} onClick={() => void mutate('save')}>{t('platform.clientRasConfiguration.saveOnly')}</Button>
            <Button type="button" size="sm" disabled={busy || invalidFields.size > 0} onClick={() => void mutate('publish')}>{t('platform.clientRasConfiguration.saveAndSync')}</Button>
          </>}
        </div>
      </footer>
    </div>
  );
}

export function ClientRasConfiguration({ device, close }: { device: PlatformClient; close: () => void }) {
  const { t } = useI18n();
  const platformIds = [...new Set(device.platforms.map(item => item.id).filter(id => supported.has(id)))].join(',');
  const platforms = platformIds ? platformIds.split(',') : [];
  const [selectedPlatform, setPlatform] = useState('');
  const platform = platforms.includes(selectedPlatform) ? selectedPlatform : platforms[0] ?? '';
  const [summaries, setSummaries] = useState<Record<string, RasConfigView>>({});
  const remember = useCallback((view: RasConfigView) => {
    setSummaries(old => ({ ...old, [view.platform]: view }));
  }, []);

  useEffect(() => {
    if (!platformIds) return;
    const controller = new AbortController();
    for (const name of platformIds.split(',')) {
      if (name === platform) continue;
      void api.read(device.id, name, controller.signal).then(view => {
        if (!controller.signal.aborted) {
          setSummaries(old => old[name] ? old : { ...old, [name]: view });
        }
      }, () => {});
    }
    return () => controller.abort();
  }, [device.id, platformIds, platform]);

  return (
    <section className="flex min-h-0 flex-col lg:flex-1" aria-label={t('platform.clientRasConfiguration.clientRasConfiguration')}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 pt-3 pb-2">
        <h2 className="font-semibold">{device.name}{' ' + t('platform.clientRasConfiguration.rasConfiguration')}</h2>
        <Button type="button" variant="outline" size="sm" onClick={close}>{t('platform.clientRasConfiguration.closeConfiguration')}</Button>
      </div>
      {platform ? (
        <>
          <div role="group" className="flex shrink-0 flex-wrap gap-2 border-b border-border px-4 py-2.5" aria-label={t('nav.filterPlatform')}>
            {platforms.map(item => <button type="button" key={item} aria-pressed={platform === item} onClick={() => setPlatform(item)}
              className="rounded-full border border-border px-3 py-1 text-[13px] hover:bg-background-secondary aria-pressed:bg-primary aria-pressed:text-primary-foreground">
              {item}
            </button>)}
          </div>
          <ConfigEditor key={platform} clientId={device.id} platform={platform} platforms={platforms}
            summaries={summaries} selectPlatform={setPlatform} remember={remember} />
        </>
      ) : <p className="px-4 pb-4 text-sm text-foreground-muted">{t('platform.clientRasConfiguration.thisClientDidNotReportAFrameworkThat')}</p>}
    </section>
  );
}

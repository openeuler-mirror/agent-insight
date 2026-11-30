'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { createAgentRuntimeSettingsClient, type RuntimeSettings } from '@/lib/api/agent-runtime-settings';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';

const api = createAgentRuntimeSettingsClient();
const statuses = (t: Translate) => (new Map([
  ['available', t('platform.runtimePreferences.available')], ['not-installed', t('platform.runtimePreferences.notInstalled')], ['adapter-missing', t('platform.runtimePreferences.unsupported')],
  ['probe-failed', t('platform.runtimePreferences.checkFailed')], ['incompatible-version', t('platform.runtimePreferences.incompatibleVersion')],
]));
const capabilities = (t: Translate) => (new Map([
  ['tool-policy', t('platform.runtimePreferences.toolPolicy')], ['session-resume', t('platform.runtimePreferences.resumeSessions')], ['cancel', t('platform.runtimePreferences.cancellationAcknowledgement')],
  ['timeout', t('platform.runtimePreferences.timeoutCleanup')], ['skill-loading', t('platform.runtimePreferences.skillLoading')], ['trace-attribution', t('platform.runtimePreferences.traceAttribution')],
]));

export function RuntimePreferences({ projectId }: { projectId: string }) {
  const { localeTag, t } = useI18n();
  const [data, setData] = useState<RuntimeSettings>();
  const [selection, setSelection] = useState<string | null>(null);
  const [error, setError] = useState<{ details: unknown }>();
  const [busy, setBusy] = useState<'load' | 'refresh' | 'save' | undefined>('load');
  const [saved, setSaved] = useState(false);
  const action = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.get(projectId, false, controller.signal).then(
      next => { if (!controller.signal.aborted) { setData(next); setSelection(next.selectedId); } },
      failure => { if (!controller.signal.aborted) setError({ details: failure }); },
    ).finally(() => { if (!controller.signal.aborted) setBusy(undefined); });
    return () => {
      controller.abort();
      action.current?.abort();
    };
  }, [projectId]);

  async function perform(type: 'refresh' | 'save') {
    if (busy || action.current) return;
    const controller = new AbortController();
    action.current = controller;
    setBusy(type);
    setError(undefined);
    setSaved(false);
    try {
      const next = type === 'refresh'
        ? await api.get(projectId, true, controller.signal)
        : await api.setPreference(projectId, selection, controller.signal);
      if (!controller.signal.aborted) {
        setData(next);
        setSelection(next.selectedId);
        setSaved(type === 'save');
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError({ details: failure });
    } finally {
      action.current = null;
      if (!controller.signal.aborted) setBusy(undefined);
    }
  }

  const current = data?.items.find(item => item.id === data.effectiveId);
  const dirty = !!data && selection !== data.selectedId;
  const savedMissing = data?.selectedId !== null && data?.selectedId !== undefined &&
    !data.items.some(item => item.id === data.selectedId);

  return <>
    <PageHeader title={t('nav.agentRuntimes')} description={t('platform.runtimePreferences.seeTheAvailableRuntimesAndSetAPersonal')}
      actions={<Button variant="outline" onClick={() => void perform('refresh')} disabled={!!busy}>
        {busy === 'refresh' ? t('platform.runtimePreferences.checking') : t('platform.runtimePreferences.checkAgain')}
      </Button>} />
    {busy === 'load' && <p role="status" className="text-sm text-foreground-muted">{t('platform.runtimePreferences.loadingRuntimes')}</p>}
    {error && (
      <div role="alert" className="mb-4 space-y-2 rounded-md border border-border p-3">
        <p className="break-words text-sm text-error">{errorMessage(error.details)}</p>
        {error.details instanceof ApiRequestError && error.details.status === 401 &&
          <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link>}
      </div>
    )}
    {saved && <p role="status" className="mb-3 text-sm text-foreground">{t('platform.runtimePreferences.personalDefaultSaved')}</p>}
    {data && (
      <div className="space-y-5">
        <dl className="flex flex-wrap gap-x-6 gap-y-2 rounded-md border border-border p-4 text-sm">
          <div><dt className="text-foreground-muted">{t('platform.runtimePreferences.inUse')}</dt><dd>{current ? `${current.label}${current.version ? ` ${current.version}` : ''}` : t('platform.runtimePreferences.noAvailableRuntime')}</dd></div>
          <div><dt className="text-foreground-muted">{t('platform.runtimePreferences.lastChecked')}</dt><dd><time dateTime={data.checkedAt}>{new Date(data.checkedAt).toLocaleString(localeTag)}</time></dd></div>
          {data.preferenceErrorCode && <div><dt className="text-foreground-muted">{t('platform.runtimePreferences.personalDefault')}</dt><dd>{t('platform.runtimePreferences.currentlyUnavailable') + ' '}{data.preferenceErrorCode}</dd></div>}
        </dl>
        <fieldset disabled={!!busy} className="space-y-2">
          <legend className="mb-2 font-medium">{t('platform.runtimePreferences.selectDefaultRuntime')}</legend>
          <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm">
            <input type="radio" name="runtime" checked={selection === null} onChange={() => { setSelection(null); setSaved(false); }} />
            <span>{t('platform.runtimePreferences.platformDefaultAutomatic')}</span>
          </label>
          {savedMissing && <p className="text-sm text-foreground-muted">{t('platform.runtimePreferences.savedRuntime') + ' '}{data.selectedId}{' ' + t('platform.runtimePreferences.isNoLongerAvailable')}</p>}
          {data.items.map(item => (
            <label key={item.id} className="flex items-start gap-2 rounded-md border border-border p-3 text-sm">
              <input type="radio" name="runtime" checked={selection === item.id} disabled={!item.enabled}
                onChange={() => { setSelection(item.id); setSaved(false); }} />
              <span className="min-w-0 space-y-1">
                <span className="block font-medium">{item.label}{item.version ? ` · ${item.version}` : ''}</span>
                <span className="block text-foreground-muted">
                  {statuses(t).get(item.status) ?? item.status}{item.reasonCode ? ` · ${item.reasonCode}` : ''}
                  {item.minimumVersion ? t('platform.runtimePreferences.minimumVersion', { minimumVersion: item.minimumVersion }) : ''}
                </span>
                {!!item.capabilities.length && <span className="block text-foreground-muted">
                  {item.capabilities.map(name => capabilities(t).get(name) ?? name).join('、')}
                </span>}
              </span>
            </label>
          ))}
        </fieldset>
        <Button onClick={() => void perform('save')} disabled={!dirty || !!busy}>{busy === 'save' ? t('platform.registeredModelEditor.saving') : t('platform.runtimePreferences.savePersonalDefault')}</Button>
      </div>
    )}
  </>;
}

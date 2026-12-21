'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createPlatformClientsApi, type DeviceStatus } from '@/lib/api/modules/foundation/device-management/platform-clients';

import { ClientRasConfiguration } from './ClientRasConfiguration';

const api = createPlatformClientsApi();
const pageSize = 20;
const statusLabels = (t: Translate): Record<DeviceStatus, string> => ({ online: t('platform.clientInventory.online'), offline: t('platform.clientInventory.offline'), unbound: t('platform.clientInventory.unlinked') });
type Result = { items: Awaited<ReturnType<typeof api.list>> } | { error: unknown };

export function ClientInventory() {
  const { localeTag, t } = useI18n();
  const [keyword, setKeyword] = useState('');
  const [query, setQuery] = useState<{ keyword: string; status?: DeviceStatus; page: number }>({ keyword: '', page: 1 });
  const [refresh, setRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState<string>();
  const [closedDeviceId, setClosedDeviceId] = useState<string>();
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    const request = new AbortController();
    api.list({ ...query, pageSize }, request.signal).then(
      items => { if (!request.signal.aborted) setResult({ items }); },
      error => { if (!request.signal.aborted) setResult({ error }); },
    );
    return () => request.abort();
  }, [query, refresh]);

  const data = result && 'items' in result ? result.items : undefined;
  const selected = data?.items.find(item => item.id === selectedId) ?? data?.items[0];
  const labels = statusLabels(t);

  return <div className="grid items-start gap-4 lg:h-[calc(100dvh-120px)] lg:min-h-[35rem] lg:grid-cols-[280px_minmax(0,1fr)] lg:items-stretch">
    <aside className="flex min-h-0 flex-col gap-3 rounded-xl border border-border bg-card p-3">
      <h2 className="text-sm font-semibold">{t('platform.clientInventory.selectClient')}</h2>
      <form className="shrink-0 space-y-2" onSubmit={event => {
        event.preventDefault();
        setQuery({ ...query, keyword: keyword.trim(), page: 1 });
      }}>
        <Input value={keyword} onChange={event => {
          const value = event.target.value;
          const search = value.trim();
          setKeyword(value);
          setQuery(previous => previous.keyword === search ? previous : { ...previous, keyword: search, page: 1 });
        }} maxLength={200}
          aria-label={t('platform.clientInventory.clientNameOrHostname')} placeholder={t('platform.clientInventory.clientNameOrHostname')} />
        <select className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
          aria-label={t('platform.clientInventory.onlineStatus')} value={query.status ?? ''}
          onChange={event => setQuery({ ...query, status: (event.target.value || undefined) as DeviceStatus | undefined, page: 1 })}>
          <option value="">{t('platform.clientInventory.allStatuses')}</option>
          {Object.entries(labels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select>
        <div className="flex gap-2">
          <Button type="submit" size="sm">{t('platform.clientInventory.search')}</Button>
          <Button type="button" variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>{t('platform.clientInventory.refresh')}</Button>
        </div>
      </form>
      {!result && <p role="status" className="text-sm text-foreground-muted">{t('platform.clientInventory.loadingClients')}</p>}
      {result && 'error' in result && <div role="alert" className="space-y-2 rounded-md border border-border p-3">
        <p className="break-words text-sm text-error">{errorMessage(result.error)}</p>
        {result.error instanceof ApiRequestError && result.error.status === 401 &&
          <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link>}
      </div>}
      {data?.items.length === 0 && <div className="space-y-2 p-2 text-sm text-foreground-muted">
        <p>{t('platform.clientInventory.noClientsMatchTheCurrentFilters')}</p>
        <p>{t('platform.clientInventory.installResident')}</p>
        <Link href="/accessconfig/install" className="text-primary underline">{t('nav.accessInstall')}</Link>
      </div>}
      {data && <ul className="min-h-0 max-h-[55dvh] space-y-1.5 overflow-auto lg:max-h-none lg:flex-1">
        {data.items.map(device => <li key={device.id}>
          <button type="button" onClick={() => { setSelectedId(device.id); setClosedDeviceId(undefined); }} aria-pressed={device.id === selected?.id}
            className="block w-full rounded-lg border border-border px-3 py-2 text-left hover:bg-background-secondary aria-pressed:border-primary aria-pressed:bg-primary-subtle">
            <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
              <span className={`size-2 shrink-0 rounded-full ${device.status === 'online' ? 'bg-success' : device.status === 'unbound' ? 'bg-warning' : 'bg-foreground-muted'}`} />
              <span className="truncate" title={device.name}>{device.name || device.hostname || device.id}</span>
            </span>
            <span className="mt-1 block truncate text-xs text-foreground-muted">
              {device.hostname ?? '—'} · {t('platform.clientInventory.reportedPlatformCount', { count: device.platforms.length })} · {labels[device.status]}
            </span>
          </button>
        </li>)}
      </ul>}
      {data && (data.total > data.pageSize || data.page > 1) && <div className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
        <Button type="button" size="sm" variant="outline" disabled={data.page <= 1}
          onClick={() => setQuery({ ...query, page: data.page - 1 })}>{t('dashboard.table.previous')}</Button>
        <span>{t('platform.clientInventory.pagination', { page: data.page, total: data.total })}</span>
        <Button type="button" size="sm" variant="outline" disabled={data.page * data.pageSize >= data.total}
          onClick={() => setQuery({ ...query, page: data.page + 1 })}>{t('dashboard.table.next')}</Button>
      </div>}
    </aside>
    <section className="flex min-h-96 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card lg:min-h-0">
      {!selected ? <p className="p-6 text-sm text-foreground-muted">{t('platform.clientInventory.selectClient')}</p> : <>
        <header className="shrink-0 space-y-2 border-b border-border p-4">
          <h2 className="break-words text-lg font-semibold">{selected.name} · {selected.hostname || '—'}</h2>
          <p className="break-all text-xs text-foreground-muted">
            {selected.id} · {labels[selected.status]} · {t('platform.clientInventory.lastSeen')}{' '}
            <time dateTime={selected.lastSeenAt}>{new Date(selected.lastSeenAt).toLocaleString(localeTag)}</time>
          </p>
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div className="rounded-md border border-border bg-background-secondary p-2">
              <dt className="text-foreground-muted">{t('common.version')}</dt>
              <dd>{selected.agentVersion ?? '—'}{selected.legacy && ' · ' + t('platform.clientInventory.existingWorker')}</dd>
            </div>
            <div className="rounded-md border border-border bg-background-secondary p-2">
              <dt className="text-foreground-muted">{t('platform.clientInventory.connectedFrameworks')}</dt>
              <dd>{selected.platforms.map(platform => platform.version ? platform.id + ' ' + platform.version : platform.id).join(', ') || '—'}</dd>
            </div>
          </dl>
          {selected.legacy && <p className="mt-2 rounded-md border border-border bg-background-secondary p-2 text-xs text-foreground-muted">
            {t('platform.clientRasConfiguration.legacyNoCredential')}
          </p>}
        </header>
        {!selected.legacy && selected.status !== 'unbound' && (closedDeviceId === selected.id ? <div className="p-4">
          <Button type="button" size="sm" variant="outline" onClick={() => setClosedDeviceId(undefined)}>
            {t('platform.clientInventory.rasConfiguration')}
          </Button>
        </div> : <ClientRasConfiguration key={selected.id} device={selected} close={() => setClosedDeviceId(selected.id)} />)}
      </>}
    </section>
  </div>;
}

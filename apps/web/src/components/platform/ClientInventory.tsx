'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { createPlatformClientsApi, type DeviceStatus, type PlatformClient } from '@/lib/api/platform-clients';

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
  const [selected, setSelected] = useState<PlatformClient>();
  const [result, setResult] = useState<Result>();
  useEffect(() => {
    const request = new AbortController();
    setResult(undefined);
    api.list({ ...query, pageSize }, request.signal).then(
      items => { if (!request.signal.aborted) setResult({ items }); },
      error => { if (!request.signal.aborted) setResult({ error }); },
    );
    return () => request.abort();
  }, [query, refresh]);

  return (
    <div className="space-y-4">
      <form className="flex flex-wrap items-end gap-3" onSubmit={event => {
        event.preventDefault();
        setQuery({ ...query, keyword: keyword.trim(), page: 1 });
      }}>
        <label className="space-y-1 text-sm">
          <span>{t('platform.clientInventory.clientNameOrHostname')}</span>
          <Input value={keyword} onChange={event => setKeyword(event.target.value)} maxLength={200} />
        </label>
        <label className="space-y-1 text-sm">
          <span>{t('platform.clientInventory.onlineStatus')}</span>
          <select className="block h-9 rounded-md border border-input bg-background px-2" value={query.status ?? ''}
            onChange={event => setQuery({ ...query, status: (event.target.value || undefined) as DeviceStatus | undefined, page: 1 })}>
            <option value="">{t('platform.clientInventory.allStatuses')}</option>
            {Object.entries(statusLabels(t)).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
          </select>
        </label>
        <Button type="submit">{t('platform.clientInventory.search')}</Button>
        <Button type="button" variant="outline" onClick={() => setRefresh(value => value + 1)}>{t('platform.clientInventory.refresh')}</Button>
      </form>
      {!result && <p role="status" className="text-sm text-foreground-muted">{t('platform.clientInventory.loadingClients')}</p>}
      {result && 'error' in result && (
        <div role="alert" className="space-y-2 rounded-md border border-border p-4">
          <p className="text-sm text-error">{errorMessage(result.error)}</p>
          {result.error instanceof ApiRequestError && result.error.status === 401 &&
            <Link href="/login" className="text-sm text-primary hover:underline">{t('platform.clientInstall.connectToProject')}</Link>}
        </div>
      )}
      {result && 'items' in result && (
        <>
          {result.items.items.length > 0 ? (
            <div className="overflow-auto rounded-md border border-border">
              <table className="w-full whitespace-nowrap text-left text-sm">
                <thead className="bg-background-secondary text-foreground-muted">
                  <tr>{[t('platform.clientInventory.client'), t('platform.clientInventory.hostname'), t('tracePage.filterStatus'), t('platform.clientInventory.lastSeen'), t('common.version'), t('platform.clientInventory.connectedFrameworks'), t('tracePage.columnActions')].map(label => <th className="p-3" key={label}>{label}</th>)}</tr>
                </thead>
                <tbody>
                  {result.items.items.map(device => (
                    <tr className="border-t border-border" key={device.id}>
                      <td className="p-3">
                        <p className="font-medium">{device.name}</p>
                        <p className="text-xs text-foreground-muted">{device.id}{device.legacy && t('platform.clientInventory.existingWorker')}</p>
                      </td>
                      <td className="p-3">{device.hostname ?? '—'}</td>
                      <td className="p-3">{statusLabels(t)[device.status] ?? device.status}</td>
                      <td className="p-3"><time dateTime={device.lastSeenAt}>{new Date(device.lastSeenAt).toLocaleString(localeTag)}</time></td>
                      <td className="p-3">{device.agentVersion ?? '—'}</td>
                      <td className="p-3">{device.platforms.map(platform => platform.version ? `${platform.id} ${platform.version}` : platform.id).join('、') || '—'}</td>
                      <td className="p-3">
                        <Button type="button" size="sm" variant="outline" disabled={device.legacy || device.status === 'unbound'}
                          aria-expanded={selected?.id === device.id}
                          onClick={() => setSelected(device)}>{t('platform.clientInventory.rasConfiguration')}</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className="text-sm text-foreground-muted">{t('platform.clientInventory.noClientsMatchTheCurrentFilters')}</p>}
          {(result.items.total > result.items.pageSize || result.items.page > 1) && (
            <div className="flex items-center gap-3 text-sm">
              <Button type="button" size="sm" variant="outline" disabled={result.items.page <= 1}
                onClick={() => setQuery({ ...query, page: result.items.page - 1 })}>{t('dashboard.table.previous')}</Button>
              <span>{t('platform.clientInventory.pagination', { page: result.items.page, total: result.items.total })}</span>
              <Button type="button" size="sm" variant="outline" disabled={result.items.page * result.items.pageSize >= result.items.total}
                onClick={() => setQuery({ ...query, page: result.items.page + 1 })}>{t('dashboard.table.next')}</Button>
            </div>
          )}
        </>
      )}
      {selected && <ClientRasConfiguration key={selected.id} device={selected} close={() => setSelected(undefined)} />}
    </div>
  );
}

'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { UsageOverview } from './UsageOverview';
import { createUsageClient, type UsageAccessResponse } from '@/lib/api/usage';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';

const api = createUsageClient();

export function UsageAccessGate() {
  const { t: translate } = useI18n();
  const [access, setAccess] = useState<UsageAccessResponse>();
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    const controller = new AbortController();
    api.access(controller.signal).then(result => {
      if (!controller.signal.aborted) setAccess(result);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure);
    });
    return () => controller.abort();
  }, []);

  if (access?.enabled && access.isAdmin) return <UsageOverview />;
  return <>
    <PageHeader title={translate('usage.usage-access-gate.usage-analytics')} />
    {error !== undefined
      ? <div role="alert" className="space-y-2 text-sm text-error">
        {error instanceof ApiRequestError && error.details.code === 'ROUTE_NOT_FOUND' && <p>{translate('usage.usage-access-gate.the-usage-analytics-api-is-unavailable')}</p>}
        <p>{errorMessage(error)}</p>
        {error instanceof ApiRequestError && error.status === 401 && <Link href="/login" className="text-primary hover:underline">{translate('usage.usage-access-gate.connect-to-project')}</Link>}
      </div>
      : !access
        ? <p role="status" className="text-sm text-foreground-muted">{translate('usage.usage-access-gate.checking-usage-analytics-access')}</p>
        : <p className="text-sm text-foreground-muted">{access.enabled ? translate('usage.usage-access-gate.only-platform-administrators-can-view-usage-analytics') : translate('usage.usage-access-gate.usage-statistics-have-not-yet-been-enabled')}</p>}
  </>;
}

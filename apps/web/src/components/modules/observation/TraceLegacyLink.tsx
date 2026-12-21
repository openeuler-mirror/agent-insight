'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createTraceOperations, readTracePageFilters } from '@/lib/api/modules/observation/trace-operations';

const api = createTraceOperations();

export function TraceLegacyLink({ projectId, queryString }: { projectId: string; queryString: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<unknown>();

  useEffect(() => {
    const request = new AbortController();
    setError(undefined);
    void api.resolveLegacyTraceHref(projectId, new URLSearchParams(queryString), request.signal).then(
      href => { if (href && !request.signal.aborted) router.replace(href); },
      failure => { if (!request.signal.aborted) setError(failure); },
    );
    return () => request.abort();
  }, [projectId, queryString, retry, router]);

  const filters = new URLSearchParams(Object.entries(readTracePageFilters(new URLSearchParams(queryString))));
  const back = filters.size ? '/trace?' + filters : '/trace';
  return <>
    <WorkspaceTopBar title={t('nav.trace')} />
    <PageContainer>
      {error === undefined ? <p role="status" className="text-sm text-foreground-muted">{t('observation.trace-workspace.loading-details')}</p>
        : <div className="space-y-2">
          <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>
          <div className="flex flex-wrap gap-2">
            {error instanceof ApiRequestError && error.status === 401 && <Button asChild variant="outline" size="sm">
              <Link href={'/login?' + new URLSearchParams({ returnTo: '/trace?' + queryString })}>{t('observation.trace-workspace.connect-session')}</Link>
            </Button>}
            <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>{t('tracePage.retry')}</Button>
            <Button asChild variant="ghost" size="sm"><Link href={back}>{t('tracePage.backToList')}</Link></Button>
          </div>
        </div>}
    </PageContainer>
  </>;
}

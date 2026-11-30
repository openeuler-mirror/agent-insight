import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { TraceSearch } from '@/components/observation/TraceSearch';
import { TraceWorkspace } from '@/components/observation/TraceWorkspace';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { traceFilterKeys, type TraceFilters } from '@/lib/api/trace-operations';

export const dynamic = 'force-dynamic';

export default async function TracePage({
  searchParams,
}: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { t } = await getServerI18n();
  const inputs = await searchParams;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  if (inputs.view !== 'search') return <TraceWorkspace projectId={projectId} />;

  const filters: TraceFilters = {};
  for (const key of traceFilterKeys) {
    const value = inputs[key];
    if (typeof value === 'string') filters[key] = value;
  }
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/trace" projectId={projectId} />
    <main className="min-w-0 flex-1">
      <PageContainer>
        <PageHeader title={t('web.pages.filterRuns')} actions={<Link href="/version-management" className="text-sm text-primary hover:underline">{t('web.pages.manageTags')}</Link>} />
        <TraceSearch key={JSON.stringify(filters)} projectId={projectId} filters={filters} />
      </PageContainer>
    </main>
  </div>;
}

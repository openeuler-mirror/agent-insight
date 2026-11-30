import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { VersionManagement } from '@/components/observation/VersionManagement';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.versionManagement') + ' · Agent Insight' };
}

export default async function VersionManagementPage() {
  const { t } = await getServerI18n();
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/version-management" projectId={projectId} />
    <main className="min-w-0 flex-1">
      <PageContainer>
        <PageHeader title={t('web.pages.versionManagement')} description={t('web.pages.manageVersionsHelp')}
          actions={<Link href="/version-analysis" className="text-sm text-primary hover:underline">{t('web.pages.versionAnalysis')}</Link>} />
        <VersionManagement projectId={projectId} />
      </PageContainer>
    </main>
  </div>;
}

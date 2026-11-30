import { getServerI18n } from '@/i18n/server';
import { ClientInventory } from '@/components/platform/ClientInventory';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.clients') + ' · Agent Insight' };
}

export default async function ClientsPage() {
  const { t } = await getServerI18n();
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/accessconfig/client" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <PageHeader title={t('web.pages.clients')} description={t('web.pages.clientStatusHelp')} />
          <ClientInventory />
        </PageContainer>
      </main>
    </div>
  );
}

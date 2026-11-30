import { getServerI18n } from '@/i18n/server';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { UsageAccessGate } from '@/components/usage/UsageAccessGate';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.usage') + ' · Agent Insight' };
}

export default function UsagePage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/usage" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer variant="canvas">
          <UsageAccessGate />
        </PageContainer>
      </main>
    </div>
  );
}

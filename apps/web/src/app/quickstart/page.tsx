import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';
import { QuickstartGuide } from '@/components/platform/QuickstartGuide';
import { Button } from '@/components/ui/button';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.quickstart') + ' · Agent Insight' };
}

export default async function QuickstartPage() {
  const { t } = await getServerI18n();
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/quickstart" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <PageHeader title={t('web.pages.quickstart')} description={t('web.pages.quickstartHelp')}
            actions={<Button asChild variant="outline" size="sm"><Link href="/login">{t('web.pages.connectProject')}</Link></Button>} />
          <QuickstartGuide />
        </PageContainer>
      </main>
    </div>
  );
}

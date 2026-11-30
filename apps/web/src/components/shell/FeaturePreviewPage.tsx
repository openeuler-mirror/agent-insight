import { getServerI18n } from '@/i18n/server';
import { PageContainer, PageHeader } from './PageContainer';
import { WorkspaceNavigation } from './WorkspaceNavigation';

export async function FeaturePreviewPage({ active, title, description }: {
  active: '/security' | '/skill-release' | '/optapi';
  title: string;
  description: string;
}) {
  const { t } = await getServerI18n();
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active={active} projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <PageHeader title={title} description={description} />
          <p className="text-sm text-foreground-muted">{t('web.pages.comingSoon')}</p>
        </PageContainer>
      </main>
    </div>
  );
}

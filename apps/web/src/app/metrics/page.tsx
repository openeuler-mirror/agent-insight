import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { CustomEvaluatorCatalog } from '@/components/evaluation/CustomEvaluatorWorkspace';
import { EvaluatorCatalog } from '@/components/evaluation/EvaluatorCatalog';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.evaluators') + ' · Agent Insight' };
}

export default async function MetricsPage() {
  const { t } = await getServerI18n();
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/metrics" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <PageHeader title={t('web.pages.evaluators')} description={t('web.pages.evaluatorHelp')}
            actions={<Button size="sm" variant="outline" asChild><Link href="/metrics/config">{t('web.pages.evalConfig')}</Link></Button>} />
          <div className="space-y-4"><EvaluatorCatalog projectId={projectId} /><CustomEvaluatorCatalog projectId={projectId} /></div>
        </PageContainer>
      </main>
    </div>
  );
}

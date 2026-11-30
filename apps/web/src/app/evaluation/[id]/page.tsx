import { getServerI18n } from '@/i18n/server';
import { EvaluationRedirect } from '@/components/evaluation/EvaluationRedirect';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.evaluationDetail') + ' · Agent Insight' };
}

export default async function EvaluationPage({ params }: { params: Promise<{ id: string }> }) {
  const { t } = await getServerI18n();
  const { id } = await params;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/skill-eval" projectId={projectId} />
    <main className="min-w-0 flex-1">
      <PageContainer><PageHeader title={t('web.pages.evaluationDetail')} /><EvaluationRedirect projectId={projectId} id={id} /></PageContainer>
    </main>
  </div>;
}

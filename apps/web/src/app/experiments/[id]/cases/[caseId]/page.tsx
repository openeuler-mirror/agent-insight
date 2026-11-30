import { getServerI18n } from '@/i18n/server';
import { ExperimentCaseDetail } from '@/components/evaluation/ExperimentCaseDetail';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.experimentCase') + ' · Agent Insight' };
}

export default async function ExperimentCasePage({ params }: { params: Promise<{ id: string; caseId: string }> }) {
  const { id, caseId } = await params;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/experiments" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <ExperimentCaseDetail key={JSON.stringify([id, caseId])} projectId={projectId} id={id} caseId={caseId} />
        </PageContainer>
      </main>
    </div>
  );
}

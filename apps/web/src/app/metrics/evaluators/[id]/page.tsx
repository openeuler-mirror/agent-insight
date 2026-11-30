import { getServerI18n } from '@/i18n/server';
import { CustomEvaluatorDetail } from '@/components/evaluation/CustomEvaluatorWorkspace';
import { EvaluatorDetail } from '@/components/evaluation/EvaluatorDetail';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.evaluatorDetail') + ' · Agent Insight' };
}

export default async function EvaluatorPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ version?: string | string[]; custom?: string | string[] }>;
}) {
  const [{ id }, { version, custom }] = await Promise.all([params, searchParams]);
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  const Detail = custom === '1' || id.startsWith('custom-') ? CustomEvaluatorDetail : EvaluatorDetail;
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/metrics" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <Detail projectId={projectId} id={id} version={typeof version === 'string' ? version : undefined} />
        </PageContainer>
      </main>
    </div>
  );
}

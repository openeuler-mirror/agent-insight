import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { CustomEvaluatorDetail } from '@/components/modules/evaluation/CustomEvaluatorWorkspace';
import { EvaluatorDetail } from '@/components/modules/evaluation/EvaluatorDetail';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.evaluatorDetail') + ' · Agent Insight' };
}

export default async function EvaluatorPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ version?: string | string[]; custom?: string | string[] }>;
}) {
  const [{ id }, { version, custom }, { t }] = await Promise.all([params, searchParams, getServerI18n()]);
  const projectId = getDeploymentProjectId();
  const isCustom = custom === '1' || id.startsWith('custom-');
  const Detail = isCustom ? CustomEvaluatorDetail : EvaluatorDetail;
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <main className="min-w-0 flex-1">
        <WorkspaceTopBar title={t(isCustom ? 'evaluation.customEvaluatorWorkspace.configureEvaluator' : 'nav.evalMetrics')} />
        <PageContainer>
          <Detail projectId={projectId} id={id} version={typeof version === 'string' ? version : undefined} />
        </PageContainer>
      </main>
    </div>
  );
}

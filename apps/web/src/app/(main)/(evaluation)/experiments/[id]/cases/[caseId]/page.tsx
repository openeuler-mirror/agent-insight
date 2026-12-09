import { notFound } from 'next/navigation';
import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { ExperimentCaseDetail } from '@/components/evaluation/ExperimentCaseDetail';
import { HarborExperimentCaseDetail } from '@/components/evaluation/HarborExperimentCaseDetail';
import { experimentCasePage, type ExperimentCasePageQuery } from '@/lib/experiment-case-page';
import { isNativeBenchmarkExperiment } from '@/lib/harbor-report';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { PageContainer } from '@/components/shell/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.experimentCase') + ' · Agent Insight' };
}

export default async function ExperimentCasePage({ params, searchParams }: {
  params: Promise<{ id: string; caseId: string }>;
  searchParams: Promise<ExperimentCasePageQuery>;
}) {
  const [{ id, caseId: segment }, query] = await Promise.all([params, searchParams]);
  let caseId: string;
  try {
    caseId = decodeURIComponent(segment);
  } catch {
    notFound();
  }
  const projectId = getDeploymentProjectId();
  const { t } = await getServerI18n();
  const benchmark = isNativeBenchmarkExperiment(id);
  const Detail = benchmark ? HarborExperimentCaseDetail : ExperimentCaseDetail;
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <main className="min-w-0 flex-1">
        <WorkspaceTopBar title={t(benchmark ? 'evaluation.harborReport.caseTitle' : 'evaluation.experimentParity.caseTitle')} />
        <PageContainer className="min-w-0 max-w-full overflow-x-hidden [&>*]:min-w-0 [&>*]:max-w-full [&>*]:shrink-0">
          <Detail key={JSON.stringify([id, caseId])} projectId={projectId} id={id} caseId={caseId} returnPage={experimentCasePage(query)} />
        </PageContainer>
      </main>
    </div>
  );
}

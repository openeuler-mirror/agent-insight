import { notFound } from 'next/navigation';
import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { ExperimentCaseDetail } from '@/components/modules/evaluation/ExperimentCaseDetail';
import { BenchmarkExperimentCaseDetail } from '@/components/modules/evaluation/HarborExperimentCaseDetail';
import { experimentCasePage, type ExperimentCasePageQuery } from '@/lib/modules/evaluation/experiment-case-page';
import { usesBenchmarkCaseReport } from '@/lib/modules/evaluation/harbor-report';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { PageContainer } from '@/components/shared/layout/PageContainer';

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
  const benchmark = usesBenchmarkCaseReport(id);
  const Detail = benchmark ? BenchmarkExperimentCaseDetail : ExperimentCaseDetail;
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <main className="min-w-0 flex-1">
        <WorkspaceTopBar title={t(benchmark ? 'evaluation.harborReport.caseTitle' : 'evaluation.experimentParity.caseTitle')} />
        <PageContainer className="!pt-2 min-w-0 max-w-full overflow-x-hidden [&>*]:min-w-0 [&>*]:max-w-full [&>*]:shrink-0">
          <Detail key={JSON.stringify([id, caseId])} projectId={projectId} id={id} caseId={caseId} returnPage={experimentCasePage(query)} />
        </PageContainer>
      </main>
    </div>
  );
}

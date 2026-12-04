import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { experimentCasePage, type ExperimentCasePageQuery } from '@/lib/experiment-case-page';
import { ExperimentWorkspace } from '@/components/evaluation/ExperimentWorkspace';

export const dynamic = 'force-dynamic';

export default async function ExperimentPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<ExperimentCasePageQuery>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  return <ExperimentWorkspace projectId={getDeploymentProjectId()} mode="detail" id={id} initialCasePage={experimentCasePage(query)} />;
}

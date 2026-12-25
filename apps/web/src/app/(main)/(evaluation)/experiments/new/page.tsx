import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { ExperimentWorkspace } from '@/components/modules/evaluation/ExperimentWorkspace';

export const dynamic = 'force-dynamic';

export default async function ExperimentNewPage({ searchParams }: {
  searchParams: Promise<{ datasetId?: string; revision?: string; reuseFrom?: string }>;
}) {
  const { datasetId, revision, reuseFrom } = await searchParams;
  const initialDataset = typeof datasetId === 'string' && datasetId.trim()
    ? { id: datasetId, revision: typeof revision === 'string' ? revision : undefined }
    : undefined;
  return <ExperimentWorkspace projectId={getDeploymentProjectId()} mode="new" initialDataset={initialDataset}
    reuseFrom={typeof reuseFrom === 'string' ? reuseFrom : undefined} />;
}

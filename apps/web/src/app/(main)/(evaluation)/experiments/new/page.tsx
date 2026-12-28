import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { ExperimentWorkspace } from '@/components/modules/evaluation/ExperimentWorkspace';

export const dynamic = 'force-dynamic';

export default async function ExperimentNewPage({ searchParams }: {
  searchParams: Promise<{ datasetId?: string; revision?: string; reuseFrom?: string; skill?: string; version?: string }>;
}) {
  const { datasetId, revision, reuseFrom, skill, version } = await searchParams;
  const initialDataset = typeof datasetId === 'string' && datasetId.trim()
    ? { id: datasetId, revision: typeof revision === 'string' ? revision : undefined }
    : undefined;
  return <ExperimentWorkspace projectId={getDeploymentProjectId()} mode="new" initialDataset={initialDataset}
    initialSkill={typeof skill === 'string' && skill.trim() && typeof version === 'string' &&
      Number.isSafeInteger(Number(version)) && Number(version) > 0 ? {name:skill,version:Number(version)} : undefined}
    reuseFrom={typeof reuseFrom === 'string' ? reuseFrom : undefined} />;
}

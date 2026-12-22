import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { DatasetWorkspace } from '@/components/modules/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default async function DatasetDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ revision?: string | string[]; version?: string | string[]; case?: string | string[]; from?: string | string[] }>;
}) {
  const [{ id }, { revision, version, case: caseId, from }] = await Promise.all([params, searchParams]);
  return <DatasetWorkspace projectId={getDeploymentProjectId()} mode="detail" id={id} fromExperiment={from === 'experiment'}
    revision={typeof revision === 'string' ? revision : typeof version === 'string' ? version : undefined} caseId={typeof caseId === 'string' ? caseId : undefined} />;
}

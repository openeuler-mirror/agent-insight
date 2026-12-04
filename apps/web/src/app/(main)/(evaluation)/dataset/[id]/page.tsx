import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { DatasetWorkspace } from '@/components/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default async function DatasetDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ revision?: string | string[]; case?: string | string[] }>;
}) {
  const [{ id }, { revision, case: caseId }] = await Promise.all([params, searchParams]);
  return <DatasetWorkspace projectId={getDeploymentProjectId()} mode="detail" id={id}
    revision={typeof revision === 'string' ? revision : undefined} caseId={typeof caseId === 'string' ? caseId : undefined} />;
}

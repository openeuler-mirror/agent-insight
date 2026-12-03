import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { DatasetWorkspace } from '@/components/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default function DatasetPage() {
  return <DatasetWorkspace projectId={getDeploymentProjectId()} />;
}

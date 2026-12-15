import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { DatasetWorkspace } from '@/components/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default function NewDatasetPage() {
  return <DatasetWorkspace projectId={getDeploymentProjectId()} mode="create" />;
}

import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { DatasetWorkspace } from '@/components/modules/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default function NewDatasetPage() {
  return <DatasetWorkspace projectId={getDeploymentProjectId()} mode="create" />;
}

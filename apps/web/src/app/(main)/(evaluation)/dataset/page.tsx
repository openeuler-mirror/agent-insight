import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { DatasetWorkspace } from '@/components/modules/evaluation/DatasetWorkspace';

export const dynamic = 'force-dynamic';

export default function DatasetPage() {
  return <DatasetWorkspace projectId={getDeploymentProjectId()} />;
}

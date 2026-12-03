import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { ExperimentWorkspace } from '@/components/evaluation/ExperimentWorkspace';

export const dynamic = 'force-dynamic';

export default function ExperimentsPage() {
  return <ExperimentWorkspace projectId={getDeploymentProjectId()} mode="list" />;
}

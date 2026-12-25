import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { ExperimentWorkspace } from '@/components/modules/evaluation/ExperimentWorkspace';

export const dynamic = 'force-dynamic';

export default function ExperimentsPage() {
  return <ExperimentWorkspace projectId={getDeploymentProjectId()} mode="list" />;
}

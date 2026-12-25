import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { ExperimentOptimization } from '@/components/modules/optimization/ExperimentOptimization';

export const dynamic = 'force-dynamic';

export default function SkillOptimizationPage() {
  const projectId = getDeploymentProjectId();
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <ExperimentOptimization projectId={projectId} />
  </main>;
}

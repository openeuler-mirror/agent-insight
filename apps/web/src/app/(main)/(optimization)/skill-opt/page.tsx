import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { SkillOptimizationCatalog } from '@/components/modules/optimization/SkillOptimization';

export const dynamic = 'force-dynamic';

export default function SkillOptimizationPage() {
  const projectId = getDeploymentProjectId();
  return <main className="min-w-0 flex-1"><SkillOptimizationCatalog projectId={projectId} /></main>;
}

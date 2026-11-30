import { SkillOptimizationCatalog } from '@/components/optimization/SkillOptimization';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';

export default function SkillOptimizationPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <WorkspaceNavigation active="/skill-opt" projectId={projectId} />
      <PageContainer variant="wide"><SkillOptimizationCatalog projectId={projectId} /></PageContainer>
    </div>
  );
}

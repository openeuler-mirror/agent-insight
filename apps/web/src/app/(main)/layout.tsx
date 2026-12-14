import { WorkspaceShell } from '@/components/shell/WorkspaceShell';
import { getDeploymentProjectId } from '@/lib/server/deployment-project';

export default function MainLayout({ children }: { children: React.ReactNode }) {
  return <WorkspaceShell projectId={getDeploymentProjectId()}>{children}</WorkspaceShell>;
}

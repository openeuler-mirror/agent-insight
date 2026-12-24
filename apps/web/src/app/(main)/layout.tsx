import { cookies } from 'next/headers';
import { WorkspaceShell } from '@/components/shared/layout/WorkspaceShell';
import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';

export default async function MainLayout({ children }: { children: React.ReactNode }) {
  const jar = await cookies();
  const session = jar.has('obs_session') ? 'project' : jar.has('ai_account_session') ? 'account' : 'guest';
  return <WorkspaceShell projectId={getDeploymentProjectId()} session={session}>{children}</WorkspaceShell>;
}

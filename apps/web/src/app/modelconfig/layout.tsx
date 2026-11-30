import type { ReactNode } from 'react';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';

export default function ModelConfigLayout({ children }: { children: ReactNode }) {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <WorkspaceNavigation active="/modelconfig/registry" projectId={projectId} />
      <PageContainer variant="wide">{children}</PageContainer>
    </div>
  );
}

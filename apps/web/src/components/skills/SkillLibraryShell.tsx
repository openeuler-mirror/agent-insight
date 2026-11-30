import type { ReactNode } from 'react';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export function SkillLibraryShell({ projectId, children }: { projectId: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <WorkspaceNavigation active="/skills" projectId={projectId} />
      <PageContainer variant="wide">{children}</PageContainer>
    </div>
  );
}

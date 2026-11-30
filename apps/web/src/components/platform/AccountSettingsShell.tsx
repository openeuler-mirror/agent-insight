import type { ReactNode } from 'react';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export function AccountSettingsShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <WorkspaceNavigation active="/config/accounts" projectId={process.env.OBS_PROJECT_ID ?? 'acceptance'} />
      <PageContainer>{children}</PageContainer>
    </div>
  );
}

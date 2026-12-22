import type { ReactNode } from 'react';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';

export function AccessConfigShell({ title, children }: {
  title: string;
  children: ReactNode;
}) {
  return <main className="flex min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={title} />
    <PageContainer variant="wide">{children}</PageContainer>
  </main>;

}

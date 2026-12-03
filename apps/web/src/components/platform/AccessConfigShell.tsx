import type { ReactNode } from 'react';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';

export function AccessConfigShell({ title, children }: {
  title: string;
  children: ReactNode;
}) {
  return <main className="flex min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={title} />
    <PageContainer variant="wide">{children}</PageContainer>
  </main>;

}

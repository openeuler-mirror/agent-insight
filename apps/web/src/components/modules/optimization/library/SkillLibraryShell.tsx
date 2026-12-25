import type { ReactNode } from 'react';
import { PageContainer } from '@/components/shared/layout/PageContainer';

export function SkillLibraryShell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen min-w-0 flex-col">
      <PageContainer variant="wide">{children}</PageContainer>
    </main>
  );
}

import type { ReactNode } from 'react';
import { PageContainer } from '@/components/shared/layout/PageContainer';

export function AccountSettingsShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <PageContainer>{children}</PageContainer>
    </div>
  );
}

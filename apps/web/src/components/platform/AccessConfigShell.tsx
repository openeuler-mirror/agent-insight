import { getServerI18n } from '@/i18n/server';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export async function AccessConfigShell({ title, children, back = false }: {
  title: string;
  children: ReactNode;
  back?: boolean;
}) {
  const { t } = await getServerI18n();
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/accessconfig" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <PageHeader title={title} actions={back && (
            <Link href="/accessconfig" className="text-sm text-primary hover:underline">{t('platform.accessConfigShell.backToIntegrations')}</Link>
          )} />
          {children}
        </PageContainer>
      </main>
    </div>
  );
}

export async function AccessFeaturePreview({ title, capabilities }: { title: string; capabilities: readonly string[] }) {
  const { t } = await getServerI18n();
  return (
    <AccessConfigShell title={title} back>
      <section className="max-w-2xl space-y-3 rounded-lg border border-border bg-background-secondary p-5">
        <p className="font-medium">{t('platform.accessConfigShell.comingSoon')}</p>
        <ul className="list-inside list-disc space-y-1 text-sm text-foreground-muted">
          {capabilities.map(item => <li key={item}>{item}</li>)}
        </ul>
      </section>
    </AccessConfigShell>
  );
}

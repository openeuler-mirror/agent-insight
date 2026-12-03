import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DiagnosisRunView } from '@/components/diagnosis/DiagnosisRunView';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { diagnosisSearchValue, safeDiagnosisReturnTo } from '@/lib/diagnosis-navigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.diagnosisDetail') + ' · Agent Insight' };
}

export default async function DiagnosisRunPage({ params, searchParams }: {
  params: Promise<{ runId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ runId }, query] = await Promise.all([params, searchParams]);
  const backHref = safeDiagnosisReturnTo(diagnosisSearchValue(query, 'returnTo'), '/fault');
  if (runId === 'agent-runtime') notFound();
  const { t } = await getServerI18n();
  const projectId = getDeploymentProjectId();
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkspaceTopBar title={t('nav.fault')} actions={
        <Button size="sm" variant="outline" asChild><Link href={backHref}>{t('common.back')}</Link></Button>
      } />
      <PageContainer>
        <DiagnosisRunView key={JSON.stringify([projectId, runId])} projectId={projectId} runId={runId} backHref={backHref} />
      </PageContainer>
    </main>
  );
}

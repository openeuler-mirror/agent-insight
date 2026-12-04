import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { DiagnosisForm } from '@/components/diagnosis/DiagnosisForm';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { Button } from '@/components/ui/button';
import { diagnosisSearchValue, safeDiagnosisReturnTo } from '@/lib/diagnosis-navigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.newDiagnosis') + ' · Agent Insight' };
}

export default async function NewDiagnosisPage({
  searchParams,
}: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { t } = await getServerI18n();
  const query = await searchParams;
  const traceId = diagnosisSearchValue(query, 'traceId');
  const traceHref = traceId && /^[a-f0-9]{32}$/i.test(traceId) ? '/trace/' + traceId : '/trace';
  const backHref = safeDiagnosisReturnTo(diagnosisSearchValue(query, 'returnTo'), traceHref);
  const projectId = getDeploymentProjectId();
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkspaceTopBar title={t('web.pages.newDiagnosis')} actions={
        <Button size="sm" variant="outline" asChild><Link href={backHref}>{t('common.back')}</Link></Button>
      } />
      <PageContainer>
        <p className="mb-4 text-sm text-foreground-muted">{t('web.pages.newDiagnosisHelp')}</p>
        <DiagnosisForm key={JSON.stringify([projectId, traceId])} projectId={projectId} initialTraceId={traceId} backHref={backHref} />
      </PageContainer>
    </main>
  );
}

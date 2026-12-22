import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import Link from 'next/link';
import { getServerI18n } from '@/i18n/server';
import { DebugWorkbench } from '@/components/modules/diagnosis/DebugWorkbench';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { diagnosisSearchValue, safeDiagnosisReturnTo } from '@/lib/modules/diagnosis/diagnosis-navigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.diagnosisExecution') + ' · Agent Insight' };
}

export default async function DebugWorkbenchPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { t } = await getServerI18n();
  const query = await searchParams;
  const skill = diagnosisSearchValue(query, 'skill');
  const version = diagnosisSearchValue(query, 'version');
  const backHref = safeDiagnosisReturnTo(diagnosisSearchValue(query, 'returnTo'), '/diagnosis');
  const numericVersion = Number(version);
  const projectId = getDeploymentProjectId();
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={t('diagnosis.debug-workbench.execution-diagnosis-runs')} actions={
      <Button size="sm" variant="outline" asChild><Link href={backHref}>{t('common.backToList')}</Link></Button>
    } />
    <PageContainer>
      <DebugWorkbench key={JSON.stringify([skill, version])} projectId={projectId} initialSkill={skill} backHref={backHref}
        initialVersion={version?.trim() && Number.isSafeInteger(numericVersion) && numericVersion >= 0 ? numericVersion : undefined} />
    </PageContainer>
  </main>;
}

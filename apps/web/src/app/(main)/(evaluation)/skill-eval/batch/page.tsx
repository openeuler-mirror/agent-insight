import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { BatchEvaluation } from '@/components/modules/evaluation/BatchEvaluation';
import { SkillEvaluationTabs } from '@/components/modules/evaluation/SkillEvaluationTabs';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { PageContainer } from '@/components/shared/layout/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.batch') + ' · Agent Insight' };
}

export default async function BatchEvaluationPage() {
  const { t } = await getServerI18n();
  const projectId = getDeploymentProjectId();
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <main className="min-w-0 flex-1">
      <WorkspaceTopBar title={t('evaluation.batchEvaluation.batchEvaluation')} />
      <SkillEvaluationTabs />
      <PageContainer><BatchEvaluation projectId={projectId} /></PageContainer></main>
  </div>;
}

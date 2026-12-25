import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { TriggerEvaluation } from '@/components/modules/evaluation/TriggerEvaluation';
import { SkillEvaluationTabs } from '@/components/modules/evaluation/SkillEvaluationTabs';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { PageContainer } from '@/components/shared/layout/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.trigger') + ' · Agent Insight' };
}

export default async function TriggerEvaluationPage({ params, searchParams }: {
  params: Promise<{ skillName: string }>; searchParams: Promise<{ version?: string }>;
}) {
  const [{ skillName }, { version }] = await Promise.all([params, searchParams]);
  const { t } = await getServerI18n();
  const projectId = getDeploymentProjectId();
  const requestedVersion = Number(version);
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <main className="min-w-0 flex-1">
      <WorkspaceTopBar title={t('evaluation.triggerEvaluation.triggerEvaluation')} />
      <SkillEvaluationTabs />
      <PageContainer>
        <TriggerEvaluation key={JSON.stringify([skillName, version])} projectId={projectId} skillName={skillName}
          initialVersion={Number.isSafeInteger(requestedVersion) && requestedVersion > 0 ? requestedVersion : undefined} />
      </PageContainer></main>
    </div>
  );
}

import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { TrajectoryEvaluation } from '@/components/modules/evaluation/TrajectoryEvaluation';
import { SkillEvaluationTabs } from '@/components/modules/evaluation/SkillEvaluationTabs';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { PageContainer } from '@/components/shared/layout/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.trajectory') + ' · Agent Insight' };
}

export default async function TrajectoryPage({ searchParams }: {
  searchParams: Promise<{ skill?: string; version?: string; backend?: string; runId?: string; taskId?: string; }>;
}) {
  const { skill, version, backend, runId, taskId } = await searchParams;
  const numericVersion = Number(version);
  const { t } = await getServerI18n();
  const projectId = getDeploymentProjectId();
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <main className="min-w-0 flex-1">
      <WorkspaceTopBar title={t('evaluation.trajectoryEvaluation.trajectoryEvaluation')} />
      <SkillEvaluationTabs />
      <PageContainer>
      <TrajectoryEvaluation key={JSON.stringify([skill, version, backend, runId, taskId])} projectId={projectId}
        backend={backend === 'independent' ? 'independent' : 'experiment'} skill={skill}
        version={version?.trim() && Number.isSafeInteger(numericVersion) && numericVersion >= 0 ? numericVersion : undefined} initialRunId={runId} initialTaskId={typeof taskId === 'string' && taskId.trim() ? taskId.trim() : undefined} />
    </PageContainer></main>
  </div>;
}

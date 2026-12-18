import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { GrayscaleEvaluation } from '@/components/evaluation/GrayscaleEvaluation';
import { SkillEvaluationTabs } from '@/components/evaluation/SkillEvaluationTabs';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { PageContainer } from '@/components/shell/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.ab') + ' · Agent Insight' };
}

export default async function GrayscaleEvaluationPage({ searchParams }: {
  searchParams: Promise<{ skill?: string; version?: string }>;
}) {
  const { skill, version } = await searchParams;
  const revision = Number(version);
  const { t } = await getServerI18n();
  const projectId = getDeploymentProjectId();
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <main className="min-w-0 flex-1">
      <WorkspaceTopBar title={t('evaluation.grayscaleEvaluation.aBEvaluation')} />
      <SkillEvaluationTabs />
      <PageContainer><GrayscaleEvaluation projectId={projectId} skill={skill}
        version={version && Number.isSafeInteger(revision) && revision > 0 ? revision : undefined} /></PageContainer></main>
    </div>
  );
}

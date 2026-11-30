import { getServerI18n } from '@/i18n/server';
import { TrajectoryEvaluation } from '@/components/evaluation/TrajectoryEvaluation';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.trajectory') + ' · Agent Insight' };
}

export default async function TrajectoryPage({ searchParams }: {
  searchParams: Promise<{ skill?: string; version?: string; backend?: string; runId?: string }>;
}) {
  const { skill, version, backend, runId } = await searchParams;
  const numericVersion = Number(version);
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/skill-eval" projectId={projectId} />
    <main className="min-w-0 flex-1"><PageContainer>
      <TrajectoryEvaluation key={JSON.stringify([skill, version, backend, runId])} projectId={projectId}
        backend={backend === 'independent' ? 'independent' : 'experiment'} skill={skill}
        version={version?.trim() && Number.isSafeInteger(numericVersion) && numericVersion >= 0 ? numericVersion : undefined} initialRunId={runId} />
    </PageContainer></main>
  </div>;
}

import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { SingleExecutionMetrics } from '@/components/modules/evaluation/SingleExecutionMetrics';
import { EvaluatorLibrary } from '@/components/modules/evaluation/EvaluatorLibrary';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.evaluators') + ' · Agent Insight' };
}

export default async function MetricsPage({ searchParams }: { searchParams: Promise<{ taskId?: string | string[] }> }) {
  const { taskId } = await searchParams;
  const projectId = getDeploymentProjectId();
  if (typeof taskId === 'string' && taskId.trim()) {
    return <main className="min-w-0 flex-1">
      <SingleExecutionMetrics key={taskId} projectId={projectId} taskId={taskId} />
    </main>;
  }
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <EvaluatorLibrary projectId={projectId} />
  </main>;
}

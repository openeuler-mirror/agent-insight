import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { SkillHistory } from '@/components/modules/optimization/SkillHistory';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.skillHistory') + ' · Agent Insight' };
}

export default async function SkillHistoryPage({ searchParams }: {
  searchParams: Promise<{ name?: string; executionId?: string; taskId?: string }>;
}) {
  const { name, executionId, taskId } = await searchParams;
  const skillName = typeof name === 'string' ? name.trim() : '';
  const locate = typeof executionId === 'string' && executionId.trim() ? { executionId: executionId.trim() }
    : typeof taskId === 'string' && taskId.trim() ? { taskId: taskId.trim() } : undefined;
  const projectId = getDeploymentProjectId();
  return <main className="min-w-0 flex-1"><SkillHistory key={JSON.stringify([projectId, skillName, locate])}
    projectId={projectId} initialName={skillName} initialExecution={locate} /></main>;
}

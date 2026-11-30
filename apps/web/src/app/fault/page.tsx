import { getServerI18n } from '@/i18n/server';
import { redirect } from 'next/navigation';
import { FaultHistory } from '@/components/diagnosis/FaultHistory';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.fault') + ' · Agent Insight' };
}

type Search = { runId?: string; executionId?: string; taskId?: string; agent?: string };

export default async function FaultPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { runId, executionId, taskId, agent } = await searchParams;
  if (typeof runId === 'string' && runId) redirect(`/diagnosis-runs/${encodeURIComponent(runId)}`);
  const selector = typeof executionId === 'string' && executionId ? { executionId }
    : typeof taskId === 'string' && taskId ? { taskId } : undefined;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <FaultHistory key={JSON.stringify([projectId, selector, agent])} projectId={projectId} selector={selector} initialAgent={typeof agent === 'string' ? agent : undefined} />;
}

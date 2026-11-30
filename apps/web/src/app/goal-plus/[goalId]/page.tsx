import { getServerI18n } from '@/i18n/server';
import { GoalPlusDetail } from '@/components/observation/GoalPlusWorkspace';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.goalDetail') + ' · Agent Insight' };
}

export default async function GoalPlusDetailPage({ params, searchParams }: {
  params: Promise<{ goalId: string }>;
  searchParams: Promise<{ sourceId?: string | string[] }>;
}) {
  const [{ goalId }, { sourceId }] = await Promise.all([params, searchParams]);
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <GoalPlusDetail projectId={projectId} goalId={goalId} sourceId={typeof sourceId === 'string' ? sourceId : undefined} />;
}

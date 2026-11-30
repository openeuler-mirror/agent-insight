import { getServerI18n } from '@/i18n/server';
import { GoalPlusList } from '@/components/observation/GoalPlusWorkspace';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.goalPlus') + ' · Agent Insight' };
}

export default function GoalPlusPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <GoalPlusList key={projectId} projectId={projectId} />;
}

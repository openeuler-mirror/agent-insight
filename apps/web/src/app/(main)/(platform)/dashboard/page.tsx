import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { FleetTrends } from '@/components/modules/observation/FleetTrends';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.dashboard') + ' · Agent Insight' };
}

export default function DashboardPage() {
  const projectId = getDeploymentProjectId();
  return <main className="min-w-0 flex-1"><FleetTrends projectId={projectId} /></main>;
}

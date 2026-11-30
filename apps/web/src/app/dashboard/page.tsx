import { getServerI18n } from '@/i18n/server';
import { FleetTrends } from '@/components/observation/FleetTrends';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.dashboard') + ' · Agent Insight' };
}

export default function DashboardPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/dashboard" projectId={projectId} />
      <main className="min-w-0 flex-1"><PageContainer><FleetTrends projectId={projectId} /></PageContainer></main>
    </div>
  );
}

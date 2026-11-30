import { getServerI18n } from '@/i18n/server';
import { QualityInsights } from '@/components/evaluation/QualityInsights';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.quality') + ' · Agent Insight' };
}

export default function QualityPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/quality" projectId={projectId} />
      <main className="min-w-0 flex-1"><PageContainer><QualityInsights projectId={projectId} /></PageContainer></main>
    </div>
  );
}

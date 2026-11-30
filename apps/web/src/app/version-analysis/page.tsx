import { getServerI18n } from '@/i18n/server';
import { VersionAnalysis } from '@/components/evaluation/VersionAnalysis';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.versionAnalysis') + ' · Agent Insight' };
}

export default async function VersionAnalysisPage({
  searchParams,
}: { searchParams: Promise<{ agentName?: string; platform?: string }> }) {
  const { agentName, platform } = await searchParams;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/version-analysis" projectId={projectId} />
      <main className="min-w-0 flex-1"><PageContainer><VersionAnalysis key={JSON.stringify([agentName, platform])} projectId={projectId} agent={agentName} framework={platform} /></PageContainer></main>
    </div>
  );
}

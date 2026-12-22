import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { VersionAnalysis } from '@/components/modules/evaluation/VersionAnalysis';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { VersionWorkspaceTabs } from '@/components/modules/observation/VersionWorkspaceTabs';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.versionAnalysis') + ' · Agent Insight' };
}

export default async function VersionAnalysisPage({
  searchParams,
}: { searchParams: Promise<{ agentName?: string; platform?: string }> }) {
  const { agentName, platform } = await searchParams;
  const projectId = getDeploymentProjectId();
  const { t } = await getServerI18n();
  return <main className="flex min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={t('nav.versionAnalysis')} />
    <VersionWorkspaceTabs active="analysis" />
    <PageContainer variant="wide">
      <VersionAnalysis key={JSON.stringify([agentName, platform])} projectId={projectId} agent={agentName} framework={platform} />
    </PageContainer>
  </main>;
}

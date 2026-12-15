import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { VersionManagement } from '@/components/observation/VersionManagement';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { VersionWorkspaceTabs } from '@/components/observation/VersionWorkspaceTabs';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.versionManagement') + ' · Agent Insight' };
}

export default async function VersionManagementPage() {
  const { t } = await getServerI18n();
  const projectId = getDeploymentProjectId();
  return <main className="flex min-w-0 flex-1 flex-col">
    <WorkspaceTopBar title={t('web.pages.versionManagement')} />
    <VersionWorkspaceTabs active="management" />
    <PageContainer variant="wide"><VersionManagement projectId={projectId} /></PageContainer>
  </main>;
}

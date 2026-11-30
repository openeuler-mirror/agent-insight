import { getServerI18n } from '@/i18n/server';
import { AgentRuntimeConsole } from '@/components/diagnosis/AgentRuntimeConsole';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.agentRuntime') + ' · Agent Insight' };
}

export default function AgentRuntimePage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/fault" projectId={projectId} />
    <main className="min-w-0 flex-1"><PageContainer>
      <AgentRuntimeConsole projectId={projectId} />
    </PageContainer></main>
  </div>;
}

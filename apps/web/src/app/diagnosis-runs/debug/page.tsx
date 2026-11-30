import { getServerI18n } from '@/i18n/server';
import { DebugWorkbench } from '@/components/diagnosis/DebugWorkbench';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.agentDebug') + ' · Agent Insight' };
}

export default async function DebugWorkbenchPage({ searchParams }: { searchParams: Promise<{ skill?: string; version?: string }> }) {
  const { skill, version } = await searchParams;
  const numericVersion = Number(version);
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation active="/fault" projectId={projectId} />
    <main className="min-w-0 flex-1"><PageContainer>
      <DebugWorkbench key={JSON.stringify([skill, version])} projectId={projectId} initialSkill={skill}
        initialVersion={version?.trim() && Number.isSafeInteger(numericVersion) && numericVersion >= 0 ? numericVersion : undefined} />
    </PageContainer></main>
  </div>;
}

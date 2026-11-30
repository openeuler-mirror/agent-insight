import { getServerI18n } from '@/i18n/server';
import { SkillGenerator } from '@/components/optimization/SkillGenerator';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.skillGenerator') + ' · Agent Insight' };
}

export default async function SkillGeneratorPage({ searchParams }: {
  searchParams: Promise<{ sessionId?: string | string[]; workbenchSessionId?: string | string[] }>;
}) {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  const { sessionId, workbenchSessionId } = await searchParams;
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/skill-generator" projectId={projectId} />
      <main className="min-w-0 flex-1"><PageContainer>
        <SkillGenerator key={JSON.stringify([projectId, sessionId, workbenchSessionId])} projectId={projectId}
          initialSessionId={typeof sessionId === 'string' ? sessionId : undefined}
          workbenchSessionId={typeof workbenchSessionId === 'string' ? workbenchSessionId : undefined} />
      </PageContainer></main>
    </div>
  );
}

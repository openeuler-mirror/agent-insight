import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { SkillGenerator } from '@/components/modules/optimization/SkillGenerator';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.skillGenerator') + ' · Agent Insight' };
}

export default async function SkillGeneratorPage({ searchParams }: {
  searchParams: Promise<{ sessionId?: string | string[]; workbenchSessionId?: string | string[] }>;
}) {
  const projectId = getDeploymentProjectId();
  const { sessionId, workbenchSessionId } = await searchParams;
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <SkillGenerator key={JSON.stringify([projectId, sessionId, workbenchSessionId])} projectId={projectId}
          initialSessionId={typeof sessionId === 'string' ? sessionId : undefined}
          workbenchSessionId={typeof workbenchSessionId === 'string' ? workbenchSessionId : undefined} />
    </main>
  );
}

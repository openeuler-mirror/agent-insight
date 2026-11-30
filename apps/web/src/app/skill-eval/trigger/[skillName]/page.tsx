import { getServerI18n } from '@/i18n/server';
import { TriggerEvaluation } from '@/components/evaluation/TriggerEvaluation';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.trigger') + ' · Agent Insight' };
}

export default async function TriggerEvaluationPage({ params, searchParams }: {
  params: Promise<{ skillName: string }>; searchParams: Promise<{ version?: string }>;
}) {
  const [{ skillName }, { version }] = await Promise.all([params, searchParams]);
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  const requestedVersion = Number(version);
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/skill-eval" projectId={projectId} />
      <main className="min-w-0 flex-1"><PageContainer>
        <TriggerEvaluation key={JSON.stringify([skillName, version])} projectId={projectId} skillName={skillName}
          initialVersion={Number.isSafeInteger(requestedVersion) && requestedVersion > 0 ? requestedVersion : undefined} />
      </PageContainer></main>
    </div>
  );
}

import { getServerI18n } from '@/i18n/server';
import { GrayscaleEvaluation } from '@/components/evaluation/GrayscaleEvaluation';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.ab') + ' · Agent Insight' };
}

export default function GrayscaleEvaluationPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/skill-eval" projectId={projectId} />
      <main className="min-w-0 flex-1"><PageContainer><GrayscaleEvaluation projectId={projectId} /></PageContainer></main>
    </div>
  );
}

import { getServerI18n } from '@/i18n/server';
import { EvaluationConfigWorkspace } from '@/components/evaluation/EvaluationConfigWorkspace';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.evalConfig') + ' · Agent Insight' };
}

export default function EvaluationConfigPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <WorkspaceNavigation projectId={projectId} active="/metrics" />
    <main className="min-w-0 flex-1"><PageContainer><EvaluationConfigWorkspace projectId={projectId} /></PageContainer></main>
  </div>;
}

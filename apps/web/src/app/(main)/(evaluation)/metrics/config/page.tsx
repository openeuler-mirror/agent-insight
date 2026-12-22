import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { EvaluationConfigWorkspace } from '@/components/modules/evaluation/EvaluationConfigWorkspace';
import { PageContainer } from '@/components/shared/layout/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.evalConfig') + ' · Agent Insight' };
}

export default function EvaluationConfigPage() {
  const projectId = getDeploymentProjectId();
  return <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
    <main className="min-w-0 flex-1"><PageContainer><EvaluationConfigWorkspace projectId={projectId} /></PageContainer></main>
  </div>;
}

import { redirect } from 'next/navigation';
import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { SkillEvaluation } from '@/components/modules/evaluation/SkillEvaluation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.skillEvaluation') + ' · Agent Insight' };
}

export default async function SkillEvaluationPage({ searchParams }: {
  searchParams: Promise<{ skill?: string; version?: string; view?: string; task?: string; taskId?: string; caseRunId?: string }>;
}) {
  const { skill, version, view, task, taskId, caseRunId } = await searchParams;
  const scope = new URLSearchParams();
  if (typeof skill === 'string' && skill.trim()) scope.set('skill', skill);
  if (typeof version === 'string' && version) scope.set('version', version);
  if (view === 'trace' || (!view && (taskId || caseRunId))) {
    if (typeof taskId === 'string' && taskId) scope.set('taskId', taskId);
    if (typeof caseRunId === 'string' && caseRunId) scope.set('runId', caseRunId);
    redirect('/skill-eval/trajectory' + (scope.size ? '?' + scope : ''));
  }
  if (view === 'gray') {
    if (typeof task === 'string' && task) scope.set('task', task);
    redirect('/skill-eval/grayscale' + (scope.size ? '?' + scope : ''));
  }

  if (!scope.has('skill')) redirect('/skill-workbench');

  const projectId = getDeploymentProjectId();
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <main className="min-w-0 flex-1">
        <SkillEvaluation projectId={projectId} />
      </main>
    </div>
  );
}

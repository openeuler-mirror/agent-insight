import { redirect } from 'next/navigation';
import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { SkillEvaluation } from '@/components/evaluation/SkillEvaluation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.skillEvaluation') + ' · Agent Insight' };
}

export default async function SkillEvaluationPage({ searchParams }: {
  searchParams: Promise<{ skill?: string; version?: string; view?: string; taskId?: string; caseRunId?: string }>;
}) {
  const { skill, version, view, taskId, caseRunId } = await searchParams;
  const scope = new URLSearchParams();
  if (typeof skill === 'string' && skill) scope.set('skill', skill);
  if (typeof version === 'string' && version) scope.set('version', version);
  if (view === 'trace' || (!view && (taskId || caseRunId))) {
    if (typeof taskId === 'string' && taskId) scope.set('taskId', taskId);
    if (typeof caseRunId === 'string' && caseRunId) scope.set('runId', caseRunId);
    redirect('/skill-eval/trajectory' + (scope.size ? '?' + scope : ''));
  }
  if (view === 'gray') redirect('/skill-eval/grayscale' + (scope.size ? '?' + scope : ''));

  const numericVersion = Number(version);
  const projectId = getDeploymentProjectId();
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <main className="min-w-0 flex-1">
        <SkillEvaluation projectId={projectId} initialSkill={skill} initialStatic={view === 'static'} initialVersion={version?.trim() && Number.isSafeInteger(numericVersion) && numericVersion >= 0 ? numericVersion : undefined} />
      </main>
    </div>
  );
}

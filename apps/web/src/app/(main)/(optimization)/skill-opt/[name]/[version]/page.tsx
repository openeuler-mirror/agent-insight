import { ExperimentOptimization } from '@/components/modules/optimization/ExperimentOptimization';
import { getServerI18n } from '@/i18n/server';
import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { notFound, redirect } from 'next/navigation';
import { optimizationNameFromSegment } from '@/lib/modules/optimization/skill-optimization-workspace';

export const dynamic = 'force-dynamic';

type PageProps = {
  params: Promise<{ name: string; version: string }>;
  searchParams: Promise<{ task?: string; diagnosis?: string; finding?: string; plan?: string }>;
};

export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('optimization.experiments.title') + ' · Agent Insight' };
}

export default async function SkillOptimizationDetail({ params, searchParams }: PageProps) {
  const { name: segment, version } = await params;
  const name = optimizationNameFromSegment(segment);
  const { task, diagnosis, finding, plan } = await searchParams;
  if (finding !== undefined && (typeof finding !== 'string' || !/^(0|[1-9]\d{0,7})$/.test(finding)) ||
      plan !== undefined && (typeof plan !== 'string' || !plan || plan.length > 256) ||
      (finding !== undefined || plan !== undefined) && (!diagnosis || typeof diagnosis !== 'string' || task || finding !== undefined && plan)) notFound();
  // A retired plan must never silently select all findings for a Skill.
  if (plan && diagnosis) redirect('/diagnosis/runs/' + encodeURIComponent(diagnosis));
  const versionNumber = Number(version);
  if (!name || !/^(0|[1-9]\d*)$/.test(version) || !Number.isSafeInteger(versionNumber)) notFound();
  if (versionNumber === 0) redirect('/skill-opt');
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <ExperimentOptimization key={JSON.stringify([name, versionNumber, task, diagnosis, finding])} projectId={getDeploymentProjectId()}
      name={name} version={versionNumber} initialTask={typeof task === 'string' ? task : undefined}
      initialFinding={finding === undefined ? undefined : Number(finding)}
      initialDiagnosis={typeof diagnosis === 'string' ? diagnosis : undefined} />
  </main>;
}

import { ExperimentOptimization } from '@/components/modules/optimization/ExperimentOptimization';
import { getServerI18n } from '@/i18n/server';
import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { notFound, redirect } from 'next/navigation';
import { optimizationNameFromSegment } from '@/lib/modules/optimization/skill-optimization-workspace';

export const dynamic = 'force-dynamic';

type PageProps = {
  params: Promise<{ name: string; version: string }>;
  searchParams: Promise<{ task?: string; diagnosis?: string }>;
};

export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('optimization.experiments.title') + ' · Agent Insight' };
}

export default async function SkillOptimizationDetail({ params, searchParams }: PageProps) {
  const { name: segment, version } = await params;
  const name = optimizationNameFromSegment(segment);
  const { task, diagnosis } = await searchParams;
  const versionNumber = Number(version);
  if (!name || !/^(0|[1-9]\d*)$/.test(version) || !Number.isSafeInteger(versionNumber)) notFound();
  if (versionNumber === 0) redirect('/skill-opt');
  return <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
    <ExperimentOptimization key={JSON.stringify([name, versionNumber, task, diagnosis])} projectId={getDeploymentProjectId()}
      name={name} version={versionNumber} initialTask={typeof task === 'string' ? task : undefined}
      initialDiagnosis={typeof diagnosis === 'string' ? diagnosis : undefined} />
  </main>;
}

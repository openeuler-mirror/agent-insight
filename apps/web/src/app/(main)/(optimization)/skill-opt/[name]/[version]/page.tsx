import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { notFound } from 'next/navigation';
import { SkillOptimizationWorkspace } from '@/components/modules/optimization/SkillOptimization';
import { optimizationNameFromSegment } from '@/lib/modules/optimization/skill-optimization-workspace';

export const dynamic = 'force-dynamic';

export default async function SkillOptimizationDetail({ params, searchParams }: {
  params: Promise<{ name: string; version: string }>;
  searchParams: Promise<{ sessionId?: string | string[]; workbenchSessionId?: string | string[] }>;
}) {
  const { name: segment, version } = await params;
  const name = optimizationNameFromSegment(segment);
  const { sessionId, workbenchSessionId } = await searchParams;
  const versionNumber = Number(version);
  if (!name || !/^(0|[1-9]\d*)$/.test(version) || !Number.isSafeInteger(versionNumber)) notFound();
  const projectId = getDeploymentProjectId();

  return (
    <main className="skopt-workspace flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <SkillOptimizationWorkspace key={JSON.stringify([name, versionNumber, sessionId, workbenchSessionId])}
          projectId={projectId} name={name} version={versionNumber}
          initialSessionId={typeof sessionId === 'string' ? sessionId : undefined}
          workbenchSessionId={typeof workbenchSessionId === 'string' ? workbenchSessionId : undefined} />
    </main>
  );
}

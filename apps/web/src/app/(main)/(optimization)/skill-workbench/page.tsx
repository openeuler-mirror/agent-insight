import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { SkillWorkbench } from '@/components/modules/optimization/workbench/SkillWorkbench';

export const dynamic = 'force-dynamic';

export default async function SkillWorkbenchPage({ searchParams }: {
  searchParams: Promise<{ sessionId?: string | string[] }>;
}) {
  const { sessionId } = await searchParams;
  const projectId = getDeploymentProjectId();
  const requestedId = typeof sessionId === 'string' && sessionId.trim() ? sessionId : undefined;
  return <main className="flex min-h-full min-w-0 flex-1 flex-col lg:h-full lg:overflow-hidden">
    <SkillWorkbench key={projectId} projectId={projectId} requestedId={requestedId} />
  </main>;
}

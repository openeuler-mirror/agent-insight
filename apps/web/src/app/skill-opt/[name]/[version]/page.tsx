import { notFound } from 'next/navigation';
import { SkillOptimizationWorkspace } from '@/components/optimization/SkillOptimization';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';

export default async function SkillOptimizationDetail({ params, searchParams }: {
  params: Promise<{ name: string; version: string }>;
  searchParams: Promise<{ sessionId?: string | string[]; workbenchSessionId?: string | string[] }>;
}) {
  const { name, version } = await params;
  const { sessionId, workbenchSessionId } = await searchParams;
  const versionNumber = Number(version);
  if (!/^(0|[1-9]\d*)$/.test(version) || !Number.isSafeInteger(versionNumber)) notFound();
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <WorkspaceNavigation active="/skill-opt" projectId={projectId} />
      <PageContainer variant="wide">
        <SkillOptimizationWorkspace key={JSON.stringify([name, versionNumber, sessionId, workbenchSessionId])}
          projectId={projectId} name={name} version={versionNumber}
          initialSessionId={typeof sessionId === 'string' ? sessionId : undefined}
          workbenchSessionId={typeof workbenchSessionId === 'string' ? workbenchSessionId : undefined} />
      </PageContainer>
    </div>
  );
}

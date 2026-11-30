import { SkillWorkbench } from '@/components/skill-workbench/SkillWorkbench';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';

export default async function SkillWorkbenchPage({ searchParams }: {
  searchParams: Promise<{ sessionId?: string | string[] }>;
}) {
  const { sessionId } = await searchParams;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  const requestedId = typeof sessionId === 'string' && sessionId.trim() ? sessionId : undefined;
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <WorkspaceNavigation active="/skill-workbench" projectId={projectId} />
      <PageContainer variant="wide"><SkillWorkbench key={projectId} projectId={projectId} requestedId={requestedId} /></PageContainer>
    </div>
  );
}

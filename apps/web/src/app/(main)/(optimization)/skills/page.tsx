import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { SkillLibraryCatalog } from '@/components/modules/optimization/library/SkillLibrary';
import { SkillLibraryShell } from '@/components/modules/optimization/library/SkillLibraryShell';
import { SkillWorkbench } from '@/components/modules/optimization/workbench/SkillWorkbench';

export const dynamic = 'force-dynamic';

export default async function SkillsPage({ searchParams }: {
  searchParams: Promise<{ openSkillId?: string | string[]; sessionId?: string | string[] }>;
}) {
  const { openSkillId, sessionId } = await searchParams;
  const projectId = getDeploymentProjectId();
  if (openSkillId !== undefined) return <SkillLibraryShell><SkillLibraryCatalog projectId={projectId} /></SkillLibraryShell>;
  const requestedId = typeof sessionId === 'string' && sessionId.trim() ? sessionId : undefined;
  return <main className="flex min-h-full min-w-0 flex-1 flex-col lg:h-full lg:overflow-hidden">
    <SkillWorkbench key={projectId} projectId={projectId} requestedId={requestedId} basePath="/skills" />
  </main>;
}

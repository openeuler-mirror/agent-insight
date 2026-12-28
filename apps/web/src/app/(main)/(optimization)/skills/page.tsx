import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { SkillLibraryCatalog } from '@/components/modules/optimization/library/SkillLibrary';
import { SkillLibraryShell } from '@/components/modules/optimization/library/SkillLibraryShell';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function SkillsPage({ searchParams }: {
  searchParams: Promise<{ openSkillId?: string | string[] }>;
}) {
  const { openSkillId } = await searchParams;
  const projectId = getDeploymentProjectId();
  if (openSkillId !== undefined) return <SkillLibraryShell><SkillLibraryCatalog projectId={projectId} /></SkillLibraryShell>;
  redirect('/skill-opt');
}

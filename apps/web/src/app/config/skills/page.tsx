import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { SkillLibraryCatalog } from '@/components/skills/SkillLibrary';
import { SkillLibraryShell } from '@/components/skills/SkillLibraryShell';

export const dynamic = 'force-dynamic';

export default function SkillSettingsPage() {
  const projectId = getDeploymentProjectId();
  return <SkillLibraryShell><SkillLibraryCatalog key={projectId} projectId={projectId} /></SkillLibraryShell>;
}

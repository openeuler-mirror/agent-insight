import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { SkillLibraryCatalog } from '@/components/modules/optimization/library/SkillLibrary';
import { SkillLibraryShell } from '@/components/modules/optimization/library/SkillLibraryShell';

export const dynamic = 'force-dynamic';

export default function SkillSettingsPage() {
  const projectId = getDeploymentProjectId();
  return <SkillLibraryShell><SkillLibraryCatalog key={projectId} projectId={projectId} /></SkillLibraryShell>;
}

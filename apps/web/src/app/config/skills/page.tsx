import { SkillLibraryCatalog } from '@/components/skills/SkillLibrary';
import { SkillLibraryShell } from '@/components/skills/SkillLibraryShell';

export const dynamic = 'force-dynamic';

export default function SkillSettingsPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return <SkillLibraryShell projectId={projectId}><SkillLibraryCatalog key={projectId} projectId={projectId} /></SkillLibraryShell>;
}

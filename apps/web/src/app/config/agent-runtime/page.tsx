import { RuntimePreferences } from '@/components/platform/RuntimePreferences';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';

export default function RuntimePreferencesPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <WorkspaceNavigation active="/config/agent-runtime" projectId={projectId} />
      <PageContainer><RuntimePreferences key={projectId} projectId={projectId} /></PageContainer>
    </div>
  );
}

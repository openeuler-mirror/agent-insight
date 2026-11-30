import { getServerI18n } from '@/i18n/server';
import { SkillHistory } from '@/components/optimization/SkillHistory';
import { PageContainer } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.skillHistory') + ' · Agent Insight' };
}

export default async function SkillHistoryPage({ searchParams }: { searchParams: Promise<{ name?: string }> }) {
  const { name } = await searchParams;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/skill-history" projectId={projectId} />
      <main className="min-w-0 flex-1"><PageContainer><SkillHistory projectId={projectId} initialName={typeof name === 'string' ? name : ''} /></PageContainer></main>
    </div>
  );
}

import { EvaluatorCatalog } from '@/components/evaluation/EvaluatorCatalog';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export const metadata = { title: '评估器 · Agent Insight' };

export default function MetricsPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/metrics" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <PageHeader title="评估器" description="查看平台已注册的评估器及其必需输入。" />
          <EvaluatorCatalog projectId={projectId} />
        </PageContainer>
      </main>
    </div>
  );
}

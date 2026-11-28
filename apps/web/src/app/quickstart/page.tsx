import Link from 'next/link';
import { ArrowRight, Database, Eye, KeyRound } from 'lucide-react';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';
import { WorkspaceNavigation } from '@/components/shell/WorkspaceNavigation';

export const dynamic = 'force-dynamic';
export const metadata = { title: '快速开始 · Agent Insight' };

const steps = [
  { href: '/login', icon: KeyRound, title: '连接项目', detail: '使用管理员提供的访问凭据连接项目。', action: '连接会话' },
  { href: '/trace', icon: Eye, title: '运行观测', detail: '导入一份 Trace 文件，查看 Agent 执行记录和 Span 的父子关系。', action: '查看 Trace' },
  { href: '/dataset', icon: Database, title: '准备评测集', detail: '浏览评测集和指定版本的用例，确认输入和期望输出。', action: '查看评测集' },
] as const;

export default function QuickstartPage() {
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground md:flex-row">
      <WorkspaceNavigation active="/quickstart" projectId={projectId} />
      <main className="min-w-0 flex-1">
        <PageContainer>
          <PageHeader title="快速开始" description="连接项目后，可以查看 Agent 的运行记录和评测用例。" />
          <ol className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {steps.map(({ href, icon: Icon, title, detail, action }) => (
              <li key={href} className="flex flex-col items-start rounded-lg border border-border bg-background-secondary p-5">
                <Icon size={20} className="text-primary" />
                <h2 className="mt-4 font-medium">{title}</h2>
                <p className="mb-4 mt-2 text-sm text-foreground-muted">{detail}</p>
                <Link href={href} className="mt-auto inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline">
                  {action}<ArrowRight size={14} aria-hidden />
                </Link>
              </li>
            ))}
          </ol>
        </PageContainer>
      </main>
    </div>
  );
}

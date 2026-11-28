import Link from 'next/link';
import { Activity, Database, FlaskConical, Rocket, Ruler } from 'lucide-react';
import { cn } from '@/lib/utils';

const entries = [
  { href: '/quickstart', label: '快速开始', icon: Rocket },
  { href: '/trace', label: 'Trace', icon: Activity },
  { href: '/dataset', label: '评测集', icon: Database },
  { href: '/metrics', label: '评估器', icon: Ruler },
  { href: '/experiments', label: '实验', icon: FlaskConical },
] as const;

export function WorkspaceNavigation({ active, projectId }: {
  active: typeof entries[number]['href'];
  projectId: string;
}) {
  return (
    <aside className="shrink-0 border-b border-border bg-background-secondary md:flex md:w-56 md:flex-col md:border-b-0 md:border-r">
      <Link href="/quickstart" className="flex h-14 items-center gap-2 px-4 text-sm font-semibold md:h-16 md:border-b md:border-border md:text-base">
        <Activity size={20} />Agent Insight
      </Link>
      <nav aria-label="主导航" className="flex gap-1 overflow-auto px-2 pb-2 md:flex-col md:px-3 md:py-4">
        {entries.map(({ href, label, icon: Icon }) => (
          <Link key={href} href={href} aria-current={href === active ? 'page' : undefined} className={cn(
            'flex shrink-0 items-center gap-2 rounded-md px-2.5 py-2 text-sm',
            href === active ? 'bg-primary-subtle font-medium text-primary' : 'text-foreground-muted hover:bg-background',
          )}>
            <Icon size={16} />{label}
          </Link>
        ))}
      </nav>
      <div className="mt-auto hidden space-y-1 p-4 text-xs text-foreground-muted md:block">
        <p>当前项目</p>
        <p className="break-all font-mono text-foreground">{projectId}</p>
      </div>
    </aside>
  );
}

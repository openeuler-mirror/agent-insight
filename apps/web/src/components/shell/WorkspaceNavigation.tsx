'use client';

import { LanguageSwitch, useI18n } from '@/i18n/provider';
import Link from 'next/link';
import {
  Activity, BarChart3, BookOpen, ClipboardList, Database, Flag, FlaskConical, Gauge, History, Monitor,
  Network, NotebookPen, Plug, Rocket, Route, Ruler, Settings, Shield, ShieldCheck, Stethoscope,
  Tag, TrendingUp, Upload, UserCog, Users, WandSparkles,
} from 'lucide-react';
import { cn } from '@/lib/utils';

const groups = [
  {
    label: 'web.nav.onboarding',
    entries: [{ href: '/quickstart', label: 'web.nav.quickstart', icon: Rocket }],
  },
  {
    label: 'web.nav.observability',
    entries: [
      { href: '/dashboard', label: 'web.nav.dashboard', icon: Gauge },
      { href: '/trace', label: 'Trace', icon: Activity },
      { href: '/agents', label: 'web.nav.agents', icon: Users },
      { href: '/observe/collaborations', label: 'web.nav.collaborations', icon: Network },
      { href: '/goal-plus', label: 'web.nav.goalPlus', icon: Flag },
      { href: '/version-management', label: 'web.nav.versionManagement', icon: Tag },
      { href: '/version-analysis', label: 'web.nav.versionAnalysis', icon: TrendingUp },
      { href: '/security', label: 'web.nav.security', icon: Shield },
    ],
  },
  {
    label: 'web.nav.evaluation',
    entries: [
      { href: '/experiments', label: 'web.nav.experiments', icon: FlaskConical },
      { href: '/dataset', label: 'web.nav.datasets', icon: Database },
      { href: '/metrics', label: 'web.nav.evaluators', icon: Ruler },
      { href: '/skill-eval', label: 'web.nav.skillEvaluation', icon: ClipboardList },
      { href: '/quality', label: 'web.nav.quality', icon: ShieldCheck },
    ],
  },
  {
    label: 'web.nav.diagnosis',
    entries: [
      { href: '/fault', label: 'web.nav.diagnosisWorkspace', icon: Stethoscope },
      { href: '/diagnosis-runs/new', label: 'web.nav.diagnoseTrace', icon: Activity },
    ],
  },
  {
    label: 'web.nav.skill',
    entries: [
      { href: '/skills', label: 'web.nav.skills', icon: BookOpen },
      { href: '/skill-history', label: 'web.nav.skillHistory', icon: History },
      { href: '/skill-generator', label: 'web.nav.skillGenerator', icon: WandSparkles },
      { href: '/skill-workbench', label: 'web.nav.workbench', icon: NotebookPen },
      { href: '/skill-opt', label: 'web.nav.optimization', icon: WandSparkles },
      { href: '/skill-release', label: 'web.nav.release', icon: Upload },
      { href: '/optapi', label: 'web.nav.optApi', icon: Route },
    ],
  },
  {
    label: 'web.nav.platform',
    entries: [
      { href: '/accessconfig', label: 'web.nav.connections', icon: Plug },
      { href: '/accessconfig/client', label: 'web.nav.clients', icon: Monitor },
      { href: '/config/agent-runtime', label: 'web.nav.runtime', icon: Settings },
      { href: '/modelconfig/registry', label: 'web.nav.models', icon: Settings },
      { href: '/config/accounts', label: 'web.nav.accounts', icon: UserCog },
      { href: '/usage', label: 'web.nav.usage', icon: BarChart3 },
    ],
  },
] as const;

export function WorkspaceNavigation({ active, projectId }: {
  active: typeof groups[number]['entries'][number]['href'];
  projectId: string;
}) {
  const { t } = useI18n();
  return (
    <aside className="shrink-0 border-b border-border bg-background-secondary md:flex md:w-56 md:flex-col md:border-b-0 md:border-r">
      <Link href="/quickstart" className="flex h-14 items-center gap-2 px-4 text-sm font-semibold md:h-16 md:border-b md:border-border md:text-base">
        <Activity size={20} />Agent Insight
      </Link>
      <div className="px-4 pb-2"><LanguageSwitch /></div>
      <nav aria-label={t("web.aria.navigation")} className="flex gap-1 overflow-auto px-2 pb-2 md:flex-col md:gap-4 md:px-3 md:py-4">
        {groups.map(({ label, entries }) => (
          <div key={label} className="contents md:block">
            <p className="mx-2 mb-1 hidden text-xs font-medium text-foreground-muted md:block">{t(label)}</p>
            {entries.map(({ href, label: name, icon: Icon }) => (
              <Link key={href} href={href} aria-current={href === active ? 'page' : undefined} className={cn(
                'flex shrink-0 items-center gap-2 rounded-md px-2.5 py-2 text-sm',
                href === active ? 'bg-primary-subtle font-medium text-primary' : 'text-foreground-muted hover:bg-background',
              )}>
                <Icon size={16} />{t(name)}
              </Link>
            ))}
          </div>
        ))}
      </nav>
      <div className="mt-auto hidden space-y-1 p-4 text-xs text-foreground-muted md:block">
        <p>{t('web.project.current')}</p>
        <p className="break-all font-mono text-foreground">{projectId}</p>
      </div>
    </aside>
  );
}

import Link from 'next/link';
import { getServerI18n } from '@/i18n/server';

export async function VersionWorkspaceTabs({ active }: { active: 'analysis' | 'management' }) {
  const { t } = await getServerI18n();
  const tabs = [
    { id: 'analysis', href: '/version-analysis', label: t('nav.versionAnalysis') },
    { id: 'management', href: '/version-management', label: t('nav.versionManagement') },
  ] as const;
  return <nav aria-label={t('nav.versionAnalysis')} className="flex min-h-[42px] shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-card px-5 whitespace-nowrap">
    {tabs.map(tab => <Link key={tab.id} href={tab.href} prefetch={false} aria-current={active === tab.id ? 'page' : undefined}
      className="relative inline-flex h-[42px] items-center px-3.5 text-xs font-medium text-foreground-secondary hover:text-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary">
      {tab.label}
      {active === tab.id && <span aria-hidden className="absolute inset-x-2.5 -bottom-px h-0.5 rounded-t-sm bg-primary" />}
    </Link>)}
  </nav>;
}

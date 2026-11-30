import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { AccessConfigShell } from '@/components/platform/AccessConfigShell';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.integrations') + ' · Agent Insight' };
}

const entries = [
  { href: '/accessconfig/install', title: 'web.pages.install', description: 'web.pages.installHelp' },
  { href: '/accessconfig/client', title: 'web.pages.clients', description: 'web.pages.clientHelp' },
  { href: '/accessconfig/channels', title: 'web.pages.channels', description: 'web.pages.comingSoon' },
  { href: '/accessconfig/health', title: 'web.pages.channelHealth', description: 'web.pages.comingSoon' },
  { href: '/accessconfig/webhooks', title: 'Webhook', description: 'web.pages.comingSoon' },
] as const;

export default async function AccessConfigPage() {
  const { t } = await getServerI18n();
  return (
    <AccessConfigShell title={t('web.pages.integrations')}>
      <ul className="grid max-w-4xl gap-4 sm:grid-cols-2">
        {entries.map(({ href, title, description }) => (
          <li key={href} className="rounded-lg border border-border bg-background-secondary">
            <Link href={href} className="block rounded-lg p-5 hover:bg-background">
              <h2 className="font-medium">{t(title)}</h2>
              <p className="mt-1 text-sm text-foreground-muted">{t(description)}</p>
            </Link>
          </li>
        ))}
      </ul>
    </AccessConfigShell>
  );
}

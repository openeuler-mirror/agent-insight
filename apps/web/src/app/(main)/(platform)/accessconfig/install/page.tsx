import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { AccessConfigShell } from '@/components/modules/platform/AccessConfigShell';
import { ClientInstall } from '@/components/modules/platform/ClientInstall';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.install') + ' · Agent Insight' };
}

export default async function AccessInstallPage() {
  const { t } = await getServerI18n();
  return <AccessConfigShell title={t('web.pages.install')}><ClientInstall projectId={getDeploymentProjectId()} /></AccessConfigShell>;
}

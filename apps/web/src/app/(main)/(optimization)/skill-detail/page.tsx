import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { SkillLibraryDetail } from '@/components/modules/optimization/library/SkillLibrary';
import { SkillLibraryShell } from '@/components/modules/optimization/library/SkillLibraryShell';
import { PageHeader } from '@/components/shared/layout/PageContainer';

export const dynamic = 'force-dynamic';

export default async function SkillDetailPage({ searchParams }: {
  searchParams: Promise<{ name?: string | string[]; version?: string | string[] }>;
}) {
  const { t } = await getServerI18n();
  const { name, version } = await searchParams;
  const projectId = getDeploymentProjectId();
  const selected = version === undefined ? undefined : Number(version);
  const validVersion = version === undefined || (typeof version === 'string' && /^(0|[1-9]\d*)$/.test(version) && Number.isSafeInteger(selected));
  const validName = typeof name === 'string' && !!name && name !== '.' && name !== '..';

  return (
    <SkillLibraryShell>
      {validName && validVersion ?
        <SkillLibraryDetail key={JSON.stringify([projectId, name, selected])} projectId={projectId} name={name} version={selected} /> :
        <>
          <PageHeader title={t('web.pages.skillDetail')} />
          <p role="alert" className="mb-3 text-sm text-error">{t('web.pages.invalidSkill')}</p>
          <Link href="/config/skills" className="text-sm text-primary hover:underline">{t('skills.skillLibrary.backToSkillManagement')}</Link>
        </>}
    </SkillLibraryShell>
  );
}

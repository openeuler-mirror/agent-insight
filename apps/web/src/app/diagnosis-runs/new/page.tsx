import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { DiagnosisForm } from '@/components/diagnosis/DiagnosisForm';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.newDiagnosis') + ' · Agent Insight' };
}

export default async function NewDiagnosisPage({
  searchParams,
}: { searchParams: Promise<{ traceId?: string }> }) {
  const { t } = await getServerI18n();
  const { traceId } = await searchParams;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <main>
      <PageContainer>
        <PageHeader title={t('web.pages.newDiagnosis')} description={t('web.pages.newDiagnosisHelp')}
          actions={<Link href="/trace" className="text-sm text-primary hover:underline">{t('web.pages.backToTraces')}</Link>} />
        <DiagnosisForm key={JSON.stringify([projectId, traceId])} projectId={projectId} initialTraceId={traceId} />
      </PageContainer>
    </main>
  );
}

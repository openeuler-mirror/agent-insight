import { getServerI18n } from '@/i18n/server';
import Link from 'next/link';
import { DiagnosisRunView } from '@/components/diagnosis/DiagnosisRunView';
import { PageContainer, PageHeader } from '@/components/shell/PageContainer';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.diagnosisDetail') + ' · Agent Insight' };
}

export default async function DiagnosisRunPage({ params }: { params: Promise<{ runId: string }> }) {
  const { t } = await getServerI18n();
  const { runId } = await params;
  const projectId = process.env.OBS_PROJECT_ID ?? 'acceptance';
  return (
    <main>
      <PageContainer>
        <PageHeader title={t('web.pages.diagnosisDetail')} description={<span className="break-all">{runId}</span>}
          actions={<Link href="/diagnosis-runs/new" className="text-sm text-primary hover:underline">{t('web.pages.newDiagnosis')}</Link>} />
        <DiagnosisRunView key={JSON.stringify([projectId, runId])} projectId={projectId} runId={runId} />
      </PageContainer>
    </main>
  );
}

import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { DiagnosisWorkspace } from '@/components/diagnosis/DiagnosisWorkspace';
import { diagnosisReportHref, diagnosisSearchValue } from '@/lib/diagnosis-navigation';
import { redirect } from 'next/navigation';
export const dynamic = 'force-dynamic';
export async function generateMetadata() { const { t } = await getServerI18n(); return { title: t('diagnosis.workspace.title') + ' · Agent Insight' }; }
export default async function DiagnosisPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const runId = diagnosisSearchValue(query, 'runId');
  if (runId) redirect(diagnosisReportHref(runId, diagnosisSearchValue(query, 'returnTo')));
  return <DiagnosisWorkspace key={JSON.stringify(query)} projectId={getDeploymentProjectId()} runId={diagnosisSearchValue(query,'runId')}
    executionId={diagnosisSearchValue(query,'executionId')} taskId={diagnosisSearchValue(query,'taskId')} />;
}

import { getDeploymentProjectId } from '@/lib/shared/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { notFound } from 'next/navigation';
import { DiagnosisRunView } from '@/components/modules/diagnosis/DiagnosisRunView';
import { diagnosisSearchValue, safeDiagnosisReturnTo } from '@/lib/modules/diagnosis/diagnosis-navigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.diagnosisDetail') + ' · Agent Insight' };
}

export default async function DiagnosisRunPage({ params, searchParams }: {
  params: Promise<{ runId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ runId }, query] = await Promise.all([params, searchParams]);
  const backHref = safeDiagnosisReturnTo(diagnosisSearchValue(query, 'returnTo'), '/diagnosis');
  if (runId === 'agent-runtime' || runId === 'new') notFound();
  const projectId = getDeploymentProjectId();
  return <DiagnosisRunView key={JSON.stringify([projectId, runId])} projectId={projectId} runId={runId} backHref={backHref} />;
}

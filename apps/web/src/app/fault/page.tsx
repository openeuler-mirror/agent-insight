import { getDeploymentProjectId } from '@/lib/server/deployment-project';
import { getServerI18n } from '@/i18n/server';
import { redirect } from 'next/navigation';
import { FaultHistory } from '@/components/diagnosis/FaultHistory';
import { diagnosisReportHref, diagnosisSearchValue, faultHref, readFaultFilters, readFaultSelector } from '@/lib/diagnosis-navigation';

export const dynamic = 'force-dynamic';
export async function generateMetadata() {
  const { t } = await getServerI18n();
  return { title: t('web.pages.fault') + ' · Agent Insight' };
}

type Search = Record<string, string | string[] | undefined>;

export default async function FaultPage({ searchParams }: { searchParams: Promise<Search> }) {
  const query = await searchParams;
  const runId = diagnosisSearchValue(query, 'runId');
  const initialFilters = readFaultFilters(query);
  const selector = readFaultSelector(query);
  if (runId && runId !== '.' && runId !== '..') redirect(diagnosisReportHref(runId, faultHref(initialFilters, selector)));
  const projectId = getDeploymentProjectId();
  return <FaultHistory key={JSON.stringify([projectId, initialFilters])} projectId={projectId}
    selector={selector} initialFilters={initialFilters} />;
}

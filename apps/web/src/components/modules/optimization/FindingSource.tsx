'use client';

import Link from 'next/link';
import { useI18n } from '@/i18n/provider';
import { findingExperimentHref } from '@/lib/modules/optimization/experiment-optimization';
import type { SourceFinding } from '@/lib/api/modules/optimization/skill-candidates';
import { diagnosisReportHref } from '@/lib/modules/diagnosis/diagnosis-navigation';

const k = 'optimization.experiments.';
const link = 'whitespace-nowrap text-xs text-primary hover:underline';

export function FindingSource({ point }: { point: Omit<SourceFinding, 'digest'> }) {
  const { t } = useI18n();
  const experimentHref = findingExperimentHref(point);
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
    {point.team && <span className="break-all text-xs font-medium">{point.team.member} · {point.caseIds.join(', ')}</span>}
    {point.diagnosisId ? <Link href={diagnosisReportHref(point.diagnosisId, experimentHref)}
      className={link} target="_blank" rel="noopener">{t(k + 'viewFindings')} ↗</Link>
      : <span className="text-xs text-foreground-muted">{t(k + 'legacyFinding')}</span>}
    {experimentHref && <Link href={experimentHref} className={link} title={point.experimentName}
      target="_blank" rel="noopener">{t(k + 'viewExperimentDetails')} ↗</Link>}
  </div>;
}

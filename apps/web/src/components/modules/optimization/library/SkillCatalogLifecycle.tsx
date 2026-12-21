'use client';

import Link from 'next/link';
import { ArrowUpRight, Check, ChevronRight } from 'lucide-react';
import { useCallback, type ReactNode } from 'react';
import { useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { OptimizationSkill } from '@/lib/api/modules/optimization/optimization';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { createSpecializedEvaluationApi } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { skillCatalogVersionLabel } from '../../../../lib/modules/optimization/skill-catalog-versions';

const library = createSkillLibraryClient();
const evaluation = createSpecializedEvaluationApi();
const copy = 'skills.catalogLifecycle.';
const tone = {
  done: { dot: 'bg-success text-success-foreground', side: 'border-l-success', badge: 'bg-success-subtle text-success' },
  warning: { dot: 'bg-warning-subtle text-warning', side: 'border-l-warning', badge: 'bg-warning-subtle text-warning' },
  error: { dot: 'bg-error-subtle text-error', side: 'border-l-error', badge: 'bg-error-subtle text-error' },
  idle: { dot: 'border border-dashed border-border bg-card text-foreground-muted', side: 'border-l-border',
    badge: 'bg-background-secondary text-foreground-muted' },
};
type Status = keyof typeof tone;

function SummaryCard({ number, title, badge, status, stats, action }: {
  number: number;
  title: string;
  badge: string;
  status: Status;
  stats: ReactNode;
  action?: ReactNode;
}) {
  return <section className={'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2 rounded-[10px] border border-l-[3px] border-border bg-card px-4 py-3.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] ' + tone[status].side}>
    <span aria-hidden className={'grid size-7 place-items-center rounded-full font-mono text-xs font-bold ' + tone[status].dot}>{number}</span>
    <div className="min-w-0">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-bold">{title}</h3>
        <span className={'rounded-sm px-[7px] py-0.5 text-[10.5px] font-semibold ' + tone[status].badge}>{badge}</span>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-foreground-muted">{stats}</div>
    </div>
    {action && <div className="col-start-2 sm:col-start-3">{action}</div>}
  </section>;
}

export function SkillCatalogLifecycle({ projectId, skill, version, calls7d, onViewContent, onViewVersions }: {
  projectId: string;
  skill: OptimizationSkill;
  version: number;
  calls7d?: number;
  onViewContent: () => void;
  onViewVersions: () => void;
}) {
  const { t, localeTag } = useI18n();
  const name = skill.name;
  const readFiles = useCallback((signal: AbortSignal) => library.getVersion(projectId, name, version, signal), [projectId, name, version]);
  const readAnalysis = useCallback((signal: AbortSignal) => evaluation.staticSummary(projectId, name, version, signal), [projectId, name, version]);
  const files = useInsightRead(readFiles)?.data?.files;
  const analysis = useInsightRead(readAnalysis);
  const latest = analysis?.data?.latest?.status === 'completed' ? analysis.data.latest : undefined;
  const issues = latest?.issuesCount ?? 0;
  const newerVersions = skill.versions.filter(row => row.version > version);
  const newest = newerVersions.reduce<typeof newerVersions[number] | undefined>((current, row) =>
    !current || row.version > current.version ? row : current, undefined);
  const selected = skill.versions.find(row => row.version === version);
  if (!selected) return null;
  const versionLabel = skillCatalogVersionLabel(selected);
  const optimizedLabel = newest ? t(copy + 'newerAvailable', { version: skillCatalogVersionLabel(newest) })
    : issues > 0 ? t(copy + 'issueCount', { count: issues }) : t(copy + 'noNewerVersion');
  const optimizationStatus: Status = newest ? 'done' : issues > 0 ? latest?.severityHistogram.high ? 'error' : 'warning' : 'idle';
  const analysisLabel = latest ? t(copy + 'analysisCompleted')
    : analysis?.error ? t(copy + 'analysisUnavailable') : analysis ? t(copy + 'noStaticAnalysis') : t('common.loading');
  const stages: { label: string; meta: string; status: Status }[] = [
    { label: t(copy + 'generated'), meta: t(copy + 'publishedVersion', { version: versionLabel }), status: 'done' },
    { label: t(copy + 'analysis'), meta: analysisLabel, status: latest ? 'done' : 'idle' },
    { label: t(copy + 'optimization'), meta: optimizedLabel, status: optimizationStatus },
  ];
  const actionClass = 'h-7 gap-1 px-2 text-xs';
  return <>
    <section className="rounded-xl border border-primary-border bg-primary-subtle px-[18px] py-4">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[11px] font-bold tracking-wide text-primary">{t(copy + 'title')}</h3>
        <span className="text-[11px] text-foreground-secondary">{t(copy + 'confirmedProgress', {
          count: stages.filter(stage => stage.status === 'done').length,
        })}</span>
      </div>
      <ol className="grid grid-cols-3 items-start gap-1">
        {stages.map(({ label, meta, status }, index) => <li key={label} className="relative flex min-w-0 flex-col items-center gap-1.5 text-center">
          {index > 0 && <span aria-hidden className="absolute -left-3.5 top-[15px] h-0.5 w-7 bg-border sm:w-8" />}
          <span aria-hidden className={'grid size-8 place-items-center rounded-full font-mono text-[13px] font-bold ' + tone[status].dot}>
            {status === 'done' ? <Check size={15} /> : index + 1}
          </span>
          <strong className="text-[12.5px]">{label}</strong>
          <span className="wrap-anywhere text-[10.5px] text-foreground-muted">{meta}</span>
        </li>)}
      </ol>
    </section>
    <div className="space-y-2.5">
      <SummaryCard number={1} title={t(copy + 'generation')} badge={t(copy + 'published')} status="done"
        stats={<>
          <span>{t(copy + 'versionCount', { count: skill.versions.length.toLocaleString(localeTag) })}</span>
          {files && <span>{t(copy + 'fileCount', { count: new Set(['SKILL.md', ...files]).size.toLocaleString(localeTag) })}</span>}
          {selected.createdAt && !Number.isNaN(Date.parse(selected.createdAt)) &&
            <span>{t('optimization.parity.versionCreatedAt', { date: new Date(selected.createdAt).toLocaleDateString(localeTag) })}</span>}
        </>}
        action={<Button type="button" variant="ghost" size="sm" className={actionClass} onClick={onViewContent}>
          {t('skills.skillLibrary.viewContent')}<ChevronRight size={13} aria-hidden />
        </Button>} />
      <SummaryCard number={2} title={t(copy + 'analysis')} badge={analysisLabel} status={latest ? 'done' : 'idle'}
        stats={<>
          {latest && <span>{t(copy + 'issueCount', { count: latest.issuesCount })}</span>}
          {calls7d !== undefined && <span>{t('skills.skillLibrary.callsInTheLast7Days')} {calls7d.toLocaleString(localeTag)}</span>}
        </>} />
      <SummaryCard number={3} title={t(copy + 'optimization')} badge={optimizedLabel} status={optimizationStatus}
        stats={newest ? <span>{t(copy + 'newerCount', { count: newerVersions.length })}</span> : latest && <>
          <span>{t(copy + 'highIssues', { count: latest.severityHistogram.high })}</span>
          <span>{t(copy + 'mediumIssues', { count: latest.severityHistogram.medium })}</span>
          <span>{t(copy + 'lowIssues', { count: latest.severityHistogram.low })}</span>
        </>}
        action={newest ? <Button type="button" variant="ghost" size="sm" className={actionClass} onClick={onViewVersions}>
          {t(copy + 'viewVersions')}<ChevronRight size={13} aria-hidden />
        </Button> : <Button variant="ghost" size="sm" asChild className={actionClass}>
          <Link href={'/skill-opt/' + encodeURIComponent(name) + '/' + version} prefetch={false} target="_blank" rel="noopener">
            {t(copy + 'openOptimization')}<ArrowUpRight size={13} aria-hidden />
          </Link>
        </Button>} />
    </div>
  </>;
}

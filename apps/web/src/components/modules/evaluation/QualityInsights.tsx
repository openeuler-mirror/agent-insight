'use client';

import { Activity, ChevronDown, GitBranch, TrendingUp, type LucideIcon } from 'lucide-react';
import { useCallback, useState, type ReactNode } from 'react';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { createEvaluationInsightsApi, type QualityReport, type QualityWindow } from '@/lib/api/modules/evaluation/evaluation-insights';
import { qualityBucketRange } from '@/lib/modules/evaluation/quality-trend';
import { formatMetric, InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { QualityConfigBar } from './QualityConfigBar';
import { QualityDimensionCards } from './QualityDimensionCards';
import { QualityProblemSummary } from './QualityProblemSummary';
import { QualityHero } from './QualityHero';
import { QualityExecutionTable } from './QualityExecutionTable';
import { QualityProcessPanel } from './QualityProcessPanel';
import { QualityTrendChart, QualityTrendLegend, type QualityTrendVisibility } from './QualityTrendChart';
import { useI18n } from '@/i18n/provider';

const api = createEvaluationInsightsApi();
const sections = [
  { id: 'verdict', title: 'qualitySummary' }, { id: 'analysis', title: 'qualityDimensions' },
  { id: 'problems', title: 'issuesLabel' }, { id: 'cost', title: 'qualityTrends' },
  { id: 'process', title: 'processDetails' }, { id: 'exec', title: 'executionDetails' },
] as const;
type QualitySection = typeof sections[number]['id'];
type FoldableSection = Extract<QualitySection, 'cost' | 'process' | 'exec'>;
type QualityDisclosure = {
  open: Record<FoldableSection, boolean>;
  changeSection(id: FoldableSection, expanded?: boolean): void;
  visibleTrend: QualityTrendVisibility;
  toggleTrend(metric: keyof QualityTrendVisibility): void;
};

function QualityEvidenceSection({ id, title, icon: Icon, iconClass, caption, controls, expanded, onToggle, children }: {
  id: FoldableSection;
  title: string;
  icon: LucideIcon;
  iconClass: string;
  caption?: string;
  controls?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return <section id={id} className="min-w-0 scroll-mt-16 rounded-xl border border-border bg-card shadow-sm">
    <div className="flex flex-wrap items-center gap-2 px-4 py-3">
      <h2 className="min-w-40 flex-1">
        <button className="flex w-full items-center gap-2 text-left text-sm font-semibold" type="button"
          aria-expanded={expanded} aria-controls={id + '-content'} onClick={onToggle}>
          <span className={'grid size-6 shrink-0 place-items-center rounded-md ' + iconClass}><Icon size={14} aria-hidden /></span>
          <span>{title}</span>
          {caption && <span className="text-[11px] font-medium text-foreground-muted">{caption}</span>}
          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs text-primary">
            {t('evaluation.qualityInsights.' + (expanded ? 'collapse' : 'expand'))}
            <ChevronDown size={12} aria-hidden className={expanded ? 'rotate-180' : undefined} />
          </span>
        </button>
      </h2>
      {expanded && controls}
    </div>
    <div id={id + '-content'} hidden={!expanded} className="border-t border-border p-4">{children}</div>
  </section>;
}

function QualityDetails({ projectId, agent, skill, report, open, changeSection, visibleTrend, toggleTrend }: QualityDisclosure & {
  projectId: string; agent: string; skill: string; report: QualityReport;
}) {
  const { t, localeTag } = useI18n();
  const [bucket, setBucket] = useState<string>();
  const [executionsRequested, setExecutionsRequested] = useState(open.exec);
  const range = (bucket && qualityBucketRange(bucket, report.trend.granularity, report.meta)) || report.meta;
  const selectedBucket = report.trend.buckets.find(point => point.bucket_ts === bucket);
  const bucketLabel = bucket ? new Date(bucket).toLocaleString(localeTag, report.trend.granularity === 'hour'
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { month: 'short', day: 'numeric' }) : undefined;
  const process = report.dimensions.process;
  function jump(id: QualitySection) {
    if (id === 'exec') setExecutionsRequested(true);
    if (id === 'cost' || id === 'process' || id === 'exec') changeSection(id, true);
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
  }
  function toggle(id: FoldableSection) {
    if (id === 'exec') setExecutionsRequested(true);
    changeSection(id);
  }
  return (
    <div className="space-y-5">
      <nav aria-label={t('evaluation.qualityInsights.sections')} className="sticky top-0 z-20 flex flex-wrap gap-1.5 bg-background py-2">
        {sections.map(({ id, title }) => <button key={id} type="button" className="ai-btn-s rounded-full" onClick={() => jump(id)}>
          {t('evaluation.qualityInsights.' + title)}
        </button>)}
      </nav>
      <QualityHero report={report} showProblems={() => jump('problems')} />
      <QualityDimensionCards dimensions={report.dimensions} openSection={jump} />
      <QualityProblemSummary projectId={projectId} report={report} />
      <QualityEvidenceSection id="cost" title={t('evaluation.qualityInsights.trendPanel.title')}
        icon={TrendingUp} iconClass="bg-warning-subtle text-warning"
        controls={<QualityTrendLegend visible={visibleTrend} toggle={toggleTrend} />}
        expanded={open.cost} onToggle={() => toggle('cost')}>
        <QualityTrendChart trend={report.trend} visible={visibleTrend} selected={bucket} onSelect={point => {
          if (!point.n_traces || !qualityBucketRange(point.bucket_ts, report.trend.granularity, report.meta)) return;
          setBucket(point.bucket_ts);
          jump('exec');
        }} />
      </QualityEvidenceSection>
      <QualityEvidenceSection id="process" title={t('evaluation.qualityInsights.processPanel.title')}
        icon={GitBranch} iconClass="bg-primary-subtle text-primary"
        caption={t('evaluation.qualityInsights.processPanel.coverage', { percentage: formatMetric(process.coverage * 100, '%', localeTag) })}
        expanded={open.process} onToggle={() => toggle('process')}>
        <QualityProcessPanel metrics={process.metrics ?? []} />
      </QualityEvidenceSection>
      <QualityExecutionTable key={JSON.stringify([range.from, range.to])} projectId={projectId} agent={agent} skill={skill}
        from={range.from} to={range.to} expanded={open.exec} requested={executionsRequested} onToggle={() => toggle('exec')}
        sampleCount={report.meta.truncated ? undefined : selectedBucket?.n_traces ?? report.meta.n}
        bucketLabel={bucketLabel} clearBucket={() => setBucket(undefined)} />
    </div>
  );
}

export function QualityInsights({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [selection, setSelection] = useState('');
  const [window, setWindow] = useState<QualityWindow>('1w');
  const [skill, setSkill] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [open, setOpen] = useState({ cost: false, process: false, exec: false });
  const [visibleTrend, setVisibleTrend] = useState<QualityTrendVisibility>({ composite: true, process: false, cost: true });
  function toggleTrend(metric: keyof QualityTrendVisibility) {
    setVisibleTrend(previous => ({ ...previous, [metric]: !previous[metric] }));
  }
  function changeSection(id: FoldableSection, expanded?: boolean) {
    setOpen(previous => ({ ...previous, [id]: expanded ?? !previous[id] }));
  }
  const readOptions = useCallback((signal: AbortSignal) => api.qualityOptions(projectId, signal), [projectId]);
  const options = useInsightRead(readOptions);
  const agent = selection || options?.data?.agents[0]?.name || '';
  const readReport = useCallback((signal: AbortSignal) => {
    const config = { agent, window, skill };
    return api.qualityReport(projectId, config, signal);
  }, [projectId, agent, window, skill]);
  return (
    <>
      <WorkspaceTopBar title={t('evaluation.qualityInsights.qualityMonitoring')} actions={agent &&
        <Button size="sm" variant="outline" onClick={() => setRefresh(value => value + 1)}>{t('evaluation.qualityInsights.refresh')}</Button>
      } />
      <PageContainer variant="wide">
        <InsightReadState state={options} loading={t('evaluation.qualityInsights.loadingFilters')} />
        {options?.data && (
          <>
            <QualityConfigBar options={options.data} agent={agent} window={window} skill={skill}
              onAgentChange={setSelection} onWindowChange={setWindow} onSkillChange={setSkill} />
            {agent ? <QualityReportPanel key={JSON.stringify([agent, window, skill, refresh])}
              readReport={readReport} projectId={projectId} agent={agent} skill={skill} open={open} changeSection={changeSection}
              visibleTrend={visibleTrend} toggleTrend={toggleTrend} /> :
              <EmptyState icon={Activity} title={t('evaluation.qualityInsights.config.noAgent')}
                description={t('evaluation.qualityInsights.config.noAgentHelp')} />}
          </>
        )}
      </PageContainer>
    </>
  );
}

function QualityReportPanel({ readReport, projectId, agent, skill, open, changeSection, visibleTrend, toggleTrend }: QualityDisclosure & {
  readReport: (signal: AbortSignal) => Promise<QualityReport>; projectId: string; agent: string; skill: string;
}) {
  const { t } = useI18n();
  const result = useInsightRead(readReport);
  return (
    <>
      <InsightReadState state={result} loading={t('evaluation.qualityInsights.loadingQualityReport')} />
      {result?.data && (result.data.meta.empty ? <EmptyState icon={Activity}
        title={t('evaluation.qualityInsights.noTracesMatchTheseFilters')} description={t('evaluation.qualityInsights.config.noTracesHelp')} /> :
        <QualityDetails report={result.data} projectId={projectId} agent={agent} skill={skill} open={open} changeSection={changeSection}
          visibleTrend={visibleTrend} toggleTrend={toggleTrend} />)}
    </>
  );
}

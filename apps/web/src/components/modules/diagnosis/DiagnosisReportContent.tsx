'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Clock, FileText, MessageSquare, Zap } from 'lucide-react';
import { ExpandableText } from '@/components/shared/ui/ExpandableText';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import type { ExecutionDiagnosisReport, DebugProgressEvent } from '@/lib/api/modules/diagnosis/execution-diagnosis';
import { DiagnosisModuleStatus } from './DiagnosisModuleStatus';
import { DiagnosisProgressFeed } from './DiagnosisProgressFeed';
import { debugModuleNames, getModuleActivity, getNewModuleSequences, groupDebugReportEvidence } from './debug-report-evidence';

interface EvidenceLocation {
  traceId?: string;
  locateSpan?: (spanId: string) => boolean;
}

const modules = (translate: Translate): Record<string, string> => ({ memory: translate('diagnosis.execution-diagnosis-panel.memory'), reflection: translate('diagnosis.execution-diagnosis-panel.reflection'), planning: translate('diagnosis.execution-diagnosis-panel.planning'), action: translate('diagnosis.execution-diagnosis-panel.action'), system: translate('diagnosis.execution-diagnosis-panel.system') });
export const debugSeverityLabels = (translate: Translate): Record<string, string> => ({ low: translate('diagnosis.execution-diagnosis-panel.low'), medium: translate('diagnosis.execution-diagnosis-panel.med'), high: translate('diagnosis.execution-diagnosis-panel.high') });
const moduleIcons = new Map<string, typeof Clock>([
  ['memory', Clock], ['reflection', MessageSquare], ['planning', CheckCircle2], ['action', Zap], ['system', FileText],
]);
const moduleNames = new Map(Object.entries(debugModuleNames));

function SpanLink({ traceId, spanId, locateSpan, children, title, className = 'text-primary hover:underline' }: EvidenceLocation & {
  spanId?: string; children?: ReactNode; title?: string; className?: string;
}) {
  const { t: translate } = useI18n();
  return traceId && spanId ? <Link href={`/trace/${encodeURIComponent(traceId)}?spanId=${encodeURIComponent(spanId)}`}
    onClick={event => {
      if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && locateSpan?.(spanId)) event.preventDefault();
    }}
    title={title} className={className}>{children ?? translate('diagnosis.execution-diagnosis-panel.jump-to-span')}</Link> : null;
}

export function DiagnosisModuleEvidence({ report, progress, running = false, failed, readError, traceId, locateSpan }: EvidenceLocation & {
  report?: ExecutionDiagnosisReport | null;
  progress: readonly DebugProgressEvent[];
  running?: boolean;
  failed: boolean;
  readError: boolean;
}) {
  const { localeTag, t } = useI18n();
  const cardsId = useId();
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [now, setNow] = useState(Date.now);
  const [arrivals, setArrivals] = useState<Map<string, number>>(() => new Map());
  const previousProgress = useRef(progress);
  const live = running && !failed && !readError && !report;
  const liveProgress = live && progress.some(event => event.module && event.module !== 'skills');
  useEffect(() => {
    if (!liveProgress) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [liveProgress]);
  useEffect(() => {
    const next = getNewModuleSequences(previousProgress.current, progress);
    previousProgress.current = progress;
    if (live && next.size) setArrivals(next);
  }, [live, progress]);
  useEffect(() => {
    if (!arrivals.size) return;
    const timer = window.setTimeout(() => setArrivals(new Map()), 750);
    return () => window.clearTimeout(timer);
  }, [arrivals]);
  const evidenceText = { maxLines: 4, expandLabel: t('diagnosis.progress.expandText'), collapseLabel: t('diagnosis.progress.collapseText') };
  const { groups, missingModules } = groupDebugReportEvidence(report ?? { issues: [] });
  const moduleEvidence = new Map(groups.map(group => [group.module, group]));
  const moduleEvents = new Map<string, DebugProgressEvent[]>();
  for (const event of progress) {
    if (!event.module || event.module === 'skills') continue;
    const events = moduleEvents.get(event.module) ?? [];
    events.push(event);
    moduleEvents.set(event.module, events);
  }
  const visible = new Set([...moduleEvents.keys(), ...moduleEvidence.keys()]);
  const missing = missingModules.filter(module => !visible.has(module));
  const localizedModules = modules(t);
  function moduleName(module: string) {
    const name = moduleNames.get(module);
    if (!name) return module;
    const label = localizedModules[module];
    return label && label !== name ? `${name} · ${label}` : name;
  }
  return <section className="space-y-2" aria-label={t('diagnosis.execution-diagnosis-panel.module-dimensions')}>
    <h4 className="px-1 text-xs font-medium text-foreground-muted">{t('diagnosis.progress.moduleHeading')}</h4>
    {[...visible].map((module, index) => {
      const Icon = moduleIcons.get(module) ?? FileText;
      const { rows = [], records = [] } = moduleEvidence.get(module) ?? {};
      const events = moduleEvents.get(module) ?? [];
      const latest = events.at(-1);
      const open = !collapsed.has(module);
      const contentId = cardsId + '-' + index;
      const hasIssues = rows.some(row => row.errorDetected);
      const hasResult = hasIssues || rows.some(row => row.errorType === 'no_error' || row.details.length > 0);
      const activity = getModuleActivity({ events, running, failed, unavailable: readError, hasFinalReport: Boolean(report), hasResult, now });
      const summary = t(activity === 'result' ? (hasIssues ? 'diagnosis.progress.moduleHasIssues' : 'diagnosis.progress.moduleHasEvidence')
        : activity === 'interrupted' ? 'diagnosis.progress.moduleInterrupted'
        : activity === 'awaiting_analysis' ? 'diagnosis.progress.moduleAwaitingAnalysis'
        : activity === 'waiting' ? 'diagnosis.progress.moduleWaiting'
        : activity === 'unknown' ? 'diagnosis.progress.moduleUnknown'
        : activity === 'missing' ? 'diagnosis.execution-diagnosis-panel.module-missing' : 'diagnosis.progress.moduleAwaitingReport');
      return <section key={module} className="rounded-lg border border-card-border bg-card shadow-sm">
        <button type="button" aria-expanded={open} aria-controls={contentId} onClick={() => setCollapsed(previous => {
          const next = new Set(previous);
          if (next.has(module)) next.delete(module);
          else next.add(module);
          return next;
        })} className="flex w-full items-start gap-3 rounded-lg p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
          {open ? <ChevronDown className="mt-0.5 size-4 shrink-0 text-foreground-muted" aria-hidden /> :
            <ChevronRight className="mt-0.5 size-4 shrink-0 text-foreground-muted" aria-hidden />}
          <Icon className="mt-0.5 size-4 shrink-0 text-foreground-secondary" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold">{moduleName(module)}</span>
              <DiagnosisModuleStatus activity={activity} arrivalSeq={live ? arrivals.get(module) : undefined} />
              {hasIssues && <span className="text-xs text-error">{t('diagnosis.execution-diagnosis-panel.module-issues')}</span>}
            </span>
            <span className="mt-1 block break-words text-xs leading-5 text-foreground-muted">{summary}</span>
            {latest && <span className="mt-1 block text-xs text-foreground-muted">{t('diagnosis.progress.lastModuleUpdate')}{' '}
              <time dateTime={latest.at} className="tabular-nums">{new Date(latest.at).toLocaleTimeString(localeTag)}</time>
            </span>}
          </span>
        </button>
        {open && <div id={contentId} className="mx-4 space-y-4 border-t border-border py-4">
          <DiagnosisProgressFeed events={events} renderRef={traceId ? ref =>
            <SpanLink traceId={traceId} spanId={ref.spanId} locateSpan={locateSpan}>Trace #{ref.traceStepIndex}</SpanLink> : undefined} />
          {moduleNames.has(module) && <details className="text-xs text-foreground-muted">
            <summary className="cursor-pointer">{t('diagnosis.progress.scope')}</summary>
            <p className="mt-2 leading-6 text-foreground-secondary">{t('diagnosis.progress.scope.' + module)}</p>
          </details>}
          {!!rows.length && <div className="space-y-3">
            <h5 className="text-xs font-medium">{t('diagnosis.progress.moduleEvidence')}</h5>
            <p className="text-xs text-foreground-muted">{t('diagnosis.progress.originalTraceOrder')}</p>
            <ol className="space-y-3">
              {rows.map(row => <li key={row.key} className="space-y-1 border-l border-border pl-3 text-xs">
                <p className="text-foreground-muted">{t('diagnosis.execution-diagnosis-panel.step-2')} {row.step}
                  {' · '}{row.errorDetected ? row.errorType : t('diagnosis.execution-diagnosis-panel.no-anomalies-detected')}
                </p>
                {row.details.map(detail =>
                  <p key={detail} className="whitespace-pre-wrap break-words text-foreground-secondary">{detail}</p>)}
                <SpanLink traceId={traceId} spanId={row.spanId} locateSpan={locateSpan} />
              </li>)}
            </ol>
            {records.length > 0 && <details className="rounded-md border border-border p-3">
              <summary className="cursor-pointer text-xs text-foreground-secondary">{t('diagnosis.progress.relatedExecutionRecords', { count: records.length })}</summary>
              <ol className="mt-3 space-y-4">
                {records.map(record => <li key={record.step + ':' + (record.spanId ?? '')} className="space-y-1 border-l border-border pl-3 text-xs">
                  <p className="break-words text-foreground-muted">
                    {t('diagnosis.execution-diagnosis-panel.step-2')} {record.step} · {record.title}{' '}
                    <SpanLink traceId={traceId} spanId={record.spanId} locateSpan={locateSpan} />
                  </p>
                  {record.agentOutput && <ExpandableText className="text-xs leading-6 text-foreground-secondary" {...evidenceText}>{record.agentOutput}</ExpandableText>}
                  {([[record.inputContext, 'diagnosis.progress.inputContext'], [record.environmentResponse, 'diagnosis.execution-diagnosis-panel.environment-response']] as const)
                    .map(([text, label]) => text && <details key={label} className="text-xs text-foreground-muted">
                      <summary className="cursor-pointer">{t(label)}</summary>
                      <ExpandableText className="mt-1 text-xs leading-6 text-foreground-secondary" {...evidenceText}>{text}</ExpandableText>
                    </details>)}
                </li>)}
              </ol>
            </details>}
          </div>}
          {report && <div className="rounded-md bg-background-secondary p-3">
            <h5 className="mb-1 text-xs font-medium">{t('diagnosis.progress.moduleResult')}</h5>
            <p className="text-xs leading-6 text-foreground-secondary">{summary}</p>
          </div>}
        </div>}
      </section>;
    })}
    {missing.length > 0 && <div className="rounded-md border border-dashed border-border px-4 py-3 text-xs leading-6 text-foreground-muted">
      <p>{missing.map(moduleName).join(' / ')}</p>
      <p>{report?.skippedReason ?? t(report ? 'diagnosis.execution-diagnosis-panel.module-missing' :
        failed ? 'diagnosis.progress.modulesInterrupted' : readError ? 'diagnosis.progress.modulesUnavailable' : 'diagnosis.progress.modulesWaiting')}</p>
    </div>}
  </section>;
}

type Finding = Omit<ExecutionDiagnosisReport['findings'][number], 'id' | 'severity'> & {
  severity?: ExecutionDiagnosisReport['findings'][number]['severity'];
};

function SupplementalEvidenceBlock({ evidence, traceId, locateSpan }: EvidenceLocation & {
  evidence: NonNullable<Finding['supplementalEvidence']>[number];
}) {
  const { t } = useI18n();
  const title = 'mb-1 text-[10.5px] font-bold tracking-wider text-foreground-muted';
  const text = 'whitespace-pre-wrap break-words text-xs leading-5 text-foreground-muted';
  const anchorStyle = 'break-words rounded border border-border px-1.5 py-0.5 text-[11px]';
  return <div className="mb-2 space-y-2 rounded-md border border-border bg-background-secondary p-2.5">
    {evidence.summary && <section>
      <h6 className={title}>{t('diagnosis.execution-diagnosis-panel.additional-conclusion')}</h6>
      <p className={text}>{evidence.summary}</p>
    </section>}
    {evidence.facts.length > 0 && <section>
      <h6 className={title}>{t('diagnosis.execution-diagnosis-panel.diagnostic-facts')}</h6>
      <ul className="space-y-0.5">{evidence.facts.map((fact, index) =>
        <li key={index} className={text}>• {fact}</li>)}</ul>
    </section>}
    {evidence.mechanism && <section>
      <h6 className={title}>{t('diagnosis.execution-diagnosis-panel.fault-mechanism')}</h6>
      <p className={text}>{evidence.mechanism}</p>
    </section>}
    {evidence.faultChain.length > 0 && <section>
      <h6 className={title}>{t('diagnosis.execution-diagnosis-panel.fault-chain')}</h6>
      <ol className="space-y-0.5">{evidence.faultChain.map((step, index) =>
        <li key={index} className={text}>{index + 1}. {step}</li>)}</ol>
    </section>}
    {evidence.correctionGuidance && <section>
      <h6 className={title}>{t('diagnosis.execution-diagnosis-panel.additional-guidance')}</h6>
      <p className={text}>{evidence.correctionGuidance}</p>
    </section>}
    {evidence.anchors.length > 0 && <section className="flex flex-wrap items-center gap-1.5">
      <span className="text-[10.5px] font-bold tracking-wider text-foreground-muted">{t('diagnosis.execution-diagnosis-panel.evidence-nodes')}</span>
      {evidence.anchors.map((anchor, index) => {
        const label = anchor.traceStepIndex != null ? '#' + anchor.traceStepIndex
          : anchor.traceNodeLabel || t('diagnosis.execution-diagnosis-panel.evidence-node-index', { index: index + 1 });
        const content = label + (anchor.note ? ' · ' + anchor.note : '');
        const name = anchor.traceNodeLabel || undefined;
        return traceId && anchor.spanId
          ? <SpanLink key={index} traceId={traceId} spanId={anchor.spanId} locateSpan={locateSpan}
            title={name} className={anchorStyle + ' text-error hover:bg-error-subtle'}>{content}</SpanLink>
          : <span key={index} title={name} className={anchorStyle + ' text-foreground-muted'}>{content}</span>;
      })}
    </section>}
  </div>;
}

function FindingCard({ finding, index, detector = false, root, traceId, locateSpan }: EvidenceLocation & {
  finding: Finding;
  index: number;
  detector?: boolean;
  root?: { label: string; spanId?: string };
}) {
  const { t } = useI18n();
  const panelId = useId();
  const [expanded, setExpanded] = useState(index === 0 && !detector);
  const sentences = detector ? [] : finding.summary.trim().match(/[^。！？.!?]+[。！？.!?]?/g) ?? [];
  const summary = sentences.length > 2 ? sentences.slice(0, 2).join('') : finding.summary;
  const notes = sentences.slice(2).join('').trim();
  const supplemental = finding.supplementalEvidence ?? [];
  const spanLink = { traceId, locateSpan };
  const chevron = 'size-3.5 shrink-0 text-foreground-muted';
  return <article className="rounded-lg border border-border bg-background-secondary p-3">
    <h5>
      <button type="button" aria-expanded={expanded} aria-controls={panelId} onClick={() => setExpanded(value => !value)}
        className="flex w-full items-start gap-2 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-card text-[11px] font-bold text-primary">
          {index + 1}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words text-[13px] font-semibold leading-6 text-foreground">{summary}</span>
          {root && <span className="mt-0.5 block break-words text-[11px] text-foreground-muted">{root.label}</span>}
        </span>
        {expanded ? <ChevronDown className={chevron + ' mt-1'} aria-hidden /> : <ChevronRight className={chevron + ' mt-1'} aria-hidden />}
      </button>
    </h5>
    <div id={panelId} hidden={!expanded} className="mt-3 space-y-3 border-t border-border pt-3">
      {detector && finding.evidence && <p className="whitespace-pre-wrap break-words text-xs leading-6">{finding.evidence}</p>}
      {((!detector && finding.evidence) || supplemental.length > 0 || root?.spanId) && <details
        className="group rounded-lg border border-border bg-card">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-left text-xs outline-none hover:bg-background-secondary focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <span className="font-semibold text-foreground-muted">{t('diagnosis.execution-diagnosis-panel.finding-evidence')}</span>
          <span className="h-px min-w-4 flex-1 bg-border" aria-hidden />
          <span className="text-[11px] text-foreground-muted">{t('diagnosis.execution-diagnosis-panel.expand-finding-evidence')}</span>
          <ChevronRight className={chevron + ' group-open:rotate-90'} aria-hidden />
        </summary>
        <div className="space-y-2 border-t border-border p-3">
          {!detector && finding.evidence && <p className="whitespace-pre-wrap break-words rounded-md border border-border bg-background-secondary p-2 font-mono text-[11.5px] leading-5 text-foreground-muted">{finding.evidence}</p>}
          <SpanLink {...spanLink} spanId={root?.spanId} />
          {supplemental.map((item, index) => <SupplementalEvidenceBlock key={index} evidence={item} {...spanLink} />)}
        </div>
      </details>}
      {notes && <section>
        <h6 className="mb-1 text-[10.5px] font-bold tracking-wider text-foreground-muted">{t('diagnosis.execution-diagnosis-panel.finding-notes')}</h6>
        <p className="whitespace-pre-wrap break-words text-xs leading-6 text-foreground-muted">{notes}</p>
      </section>}
      {finding.correctionGuidance && <section className="rounded-lg border border-border bg-card px-3 py-2.5">
        <h6 className="mb-1 text-[10.5px] font-bold tracking-wider text-foreground-muted">{t('diagnosis.execution-diagnosis-panel.finding-guidance')}</h6>
        <p className="whitespace-pre-wrap break-words text-[12.5px] leading-6 text-foreground">{finding.correctionGuidance}</p>
      </section>}
      {(finding.severity || finding.confidence != null) && <p className="flex flex-wrap gap-x-3 text-xs text-foreground-muted">
        {finding.severity && <span>{t('diagnosis.execution-diagnosis-panel.finding-severity')} {debugSeverityLabels(t)[finding.severity]}</span>}
        {finding.confidence != null && <span>{t('diagnosis.execution-diagnosis-panel.confidence')} {finding.confidence}</span>}
      </p>}
    </div>
  </article>;
}

export function DiagnosisReportContent({ report, traceId, locateSpan }: EvidenceLocation & { report: ExecutionDiagnosisReport }) {
  const { t: translate } = useI18n();
  const spanLink = { traceId, locateSpan };
  const root = report.rootCause;
  const defaultFinding = report.findings.length === 0 ? root : null;
  const rootIssue = root && report.issues.find(issue =>
    issue.module === root.criticalModule && issue.errorType === root.criticalErrorType && issue.evidence === root.evidence);
  const rootLabel = root && (modules(translate)[root.criticalModule] ?? root.criticalModule) + ' · ' + root.criticalErrorType;
  const primaryCount = report.findings.length + Number(Boolean(defaultFinding));
  const count = primaryCount + (report.detectorFindings?.length ?? 0);
  const title = translate('diagnosis.execution-diagnosis-panel.key-findings');
  return <div className="space-y-3 text-sm">
    <p className="text-foreground-muted">
      {report.modelLabel && `${report.modelLabel} · `}{report.stats.stepCount}{" "}{translate('diagnosis.execution-diagnosis-panel.steps')}{" "}{report.stats.issueCount}{" "}{translate('diagnosis.execution-diagnosis-panel.issues')}
      {' · '}{report.stats.llmCallCount}{" "}{translate('diagnosis.execution-diagnosis-panel.model-calls')}{" "}{report.stats.durationMs}{" "}{translate('diagnosis.execution-diagnosis-panel.milliseconds')}
    </p>
    {report.skippedReason && <p className="break-words">{report.skippedReason}</p>}
    {(count > 0 || !report.skippedReason) && <section aria-label={title}
      className="rounded-lg border border-card-border bg-card p-4 shadow-sm">
      <header className={count ? 'mb-3 flex items-center gap-2' : 'flex items-center gap-2'}>
        <span className="grid size-7 shrink-0 place-items-center rounded-lg border border-error-border bg-error-subtle text-error">
          <AlertTriangle size={14} aria-hidden />
        </span>
        <div className="min-w-0">
          <h4 className="text-[10.5px] font-bold tracking-[0.14em] text-error">{title}</h4>
          <p className="mt-0.5 text-sm font-bold tracking-tight text-foreground">{count
            ? translate('diagnosis.execution-diagnosis-panel.findings-overview', { count, evidence: report.issues.length })
            : translate('diagnosis.execution-diagnosis-panel.no-key-findings')}</p>
        </div>
      </header>
      {count > 0 && <div className="space-y-2">
        {defaultFinding && rootLabel && <FindingCard finding={defaultFinding} index={0} root={{ label: rootLabel, spanId: rootIssue?.spanId }} {...spanLink} />}
        {report.findings.map((finding, index) => <FindingCard key={finding.id} finding={finding} index={index} {...spanLink} />)}
        {report.detectorFindings?.map((finding, index) => <FindingCard key={'detector:' + finding.id} finding={finding} index={primaryCount + index} detector {...spanLink} />)}
      </div>}
    </section>}
    {root && !defaultFinding && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer break-words font-medium">{translate('diagnosis.execution-diagnosis-panel.root-cause')} {rootLabel}</summary>
      <div className="mt-2 space-y-1 whitespace-pre-wrap break-words">
        <p>{root.summary}</p><p>{root.evidence}</p><p>{root.correctionGuidance}</p>
        <SpanLink {...spanLink} spanId={rootIssue?.spanId} />
      </div>
    </details>}
    {report.issues.length > 0 && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer font-medium">{translate('diagnosis.execution-diagnosis-panel.issues-by-step')}{report.issues.length}）</summary>
      <ol className="mt-2 space-y-2">{report.issues.map(issue => <li key={issue.id} className="space-y-1 break-words">
        <p>{translate('diagnosis.execution-diagnosis-panel.step-2')}{" "}{issue.step} · {modules(translate)[issue.module] ?? issue.module} · {issue.errorType} · {debugSeverityLabels(translate)[issue.severity]}</p>
        <p>{issue.evidence}</p><p>{issue.reasoning}</p><SpanLink {...spanLink} spanId={issue.spanId} />
      </li>)}</ol>
    </details>}
    {!!report.stepRecords?.length && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer font-medium">{translate('diagnosis.execution-diagnosis-panel.step-record')}</summary>
      <ol className="mt-2 space-y-2">{report.stepRecords.map(item => <li key={item.step}>
        <details><summary className="cursor-pointer">{translate('diagnosis.execution-diagnosis-panel.step-2')}{" "}{item.step} · {item.title}</summary>
          <dl className="my-1 whitespace-pre-wrap break-words">
            <dt>{translate('diagnosis.execution-diagnosis-panel.input')}</dt><dd>{item.inputContext}</dd><dt>{translate('diagnosis.execution-diagnosis-panel.output')}</dt><dd>{item.agentOutput}</dd>
            <dt>{translate('diagnosis.execution-diagnosis-panel.environment-response')}</dt><dd>{item.environmentResponse}</dd>
          </dl><SpanLink {...spanLink} spanId={item.spanId} />
        </details>
      </li>)}</ol>
    </details>}
  </div>;
}

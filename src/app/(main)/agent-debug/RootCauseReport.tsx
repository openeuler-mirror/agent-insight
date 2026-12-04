import { ChevronRight, CircleCheck } from 'lucide-react';
import { diagnosisSeverities, fixDimensionLabels, modeLabel, modePath,
  type Artifacts, type DevelopmentCatalog, type DevelopmentPoint, type FindingEvidence, type Finding, type ModeNames } from '@/lib/diagnosis/presentation';

export const severityColors: Record<string, string> = { 高: 'bg-error-subtle', 中: 'bg-warning-subtle', 低: 'bg-background-tertiary' };

const chip = 'inline-flex rounded-full px-2 py-0.5 text-[11px] leading-4 font-medium';
const stepLink = 'rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary';
const quoteClass = 'whitespace-pre-wrap [overflow-wrap:anywhere]';
const reportCard = 'min-w-0 rounded-[9px] border border-card-border bg-card';
const reportSection = 'space-y-3 px-4 py-4 sm:px-5';
const reportList = 'divide-y divide-border';
const reportItem = 'min-w-0 space-y-1.5 py-3 first:pt-0 last:pb-0';
const reportText = `text-sm leading-relaxed ${quoteClass}`;
const reportQuote = `border-l border-border pl-3 text-xs leading-relaxed text-foreground-secondary ${quoteClass}`;
const reportSubheading = 'text-sm font-semibold text-foreground';
const reportChip = `${chip} bg-background-secondary text-foreground-secondary`;
const developmentRoles = [
  ['manifestation', '故障现象'],
  ['trigger', '触发条件'],
  ['direct_cause', '直接原因'],
  ['root_cause', '根本原因'],
] as const;
const severityOrder = new Map<string, number>(diagnosisSeverities.map((level, index) => [level, index]));

function severityClass(level: string) {
  return severityColors[level] ?? 'bg-background-secondary';
}

function EvidenceList({ evidence, steps, onStep }: {
  evidence: FindingEvidence[]; steps: Map<string, number>; onStep: (step: number) => void;
}) {
  return <ul className={reportList}>
    {evidence.map(({ event_id, quote, explanation }, index) => {
      const step = steps.get(event_id);
      const jump = step !== undefined && <button type="button" className={`${stepLink} ml-2 whitespace-nowrap`}
        onClick={() => onStep(step)}>查看步骤 {step}</button>;
      return <li key={event_id + ':' + index} className={reportItem}>
        {explanation && <p className={reportText}>{explanation}{jump}</p>}
        <blockquote className={reportQuote}>{quote}{!explanation && jump}</blockquote>
      </li>;
    })}
  </ul>;
}

function DevelopmentList({ rows, label, highlighted, steps, onStep }: {
  rows: { point: DevelopmentPoint | null | undefined; label: string; category?: string }[];
  label: string;
  highlighted?: boolean;
  steps: Set<number>;
  onStep: (step: number) => void;
}) {
  return <ol aria-label={label} className="ml-1.5 border-l border-card-border">
    {rows.map(({ point, label, category }, index) => {
      const step = point?.step_index;
      return <li key={index} className="relative pb-4 pl-4 last:pb-0">
        <span aria-hidden="true" className={`absolute -left-1 top-1.5 size-2 rounded-full ${
          highlighted ? 'bg-error' : 'bg-foreground-muted'
        }`} />
        <div className="flex flex-wrap items-center gap-2 font-medium">
          {label}
          {step !== undefined && (steps.has(step)
            ? <button type="button" className={stepLink} onClick={() => onStep(step)}>步骤 {step}</button>
            : <span className="text-xs text-foreground-secondary">步骤 {step}</span>)}
          {category && category !== label && <span className={reportChip}>{category}</span>}
        </div>
        <p className={`mt-1 text-sm leading-relaxed text-foreground-secondary ${quoteClass}`}>{point?.note ?? '无'}</p>
      </li>;
    })}
  </ol>;
}

export function RootCauseReport({ findings, trajectory, names, selected, onSelect, onStep, skipped, developmentNodes }: {
  findings: { step: number; f: Finding }[]; trajectory?: Artifacts['trajectory']; names: ModeNames; selected?: number;
  onSelect: (index: number) => void; onStep: (step: number) => void;
  skipped?: boolean;
  developmentNodes?: DevelopmentCatalog;
}) {
  const ordered = findings.map((item, index) => ({ ...item, index })).sort((a, b) =>
    (severityOrder.get(a.f.level) ?? Infinity) - (severityOrder.get(b.f.level) ?? Infinity) || a.step - b.step);
  const active = ordered.find(item => item.index === selected) ?? ordered[0];
  return <section aria-label="根因诊断报告" className="@container space-y-4">
    {!active ? <section className="flex items-start gap-3 rounded-[9px] border border-card-border p-4" aria-label="核查结论">
      <CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success" />
      <div>
        <h3 className="font-semibold">没有确认的故障</h3>
        <p className="mt-1 text-sm text-foreground-secondary">{skipped ? '初筛未发现疑似故障，本次诊断跳过根因核查。' : '本次核查完成。候选及排除依据可在「异常分析」查看。'}</p>
      </div>
    </section> : <div className="grid min-w-0 items-start gap-4 @min-[760px]:grid-cols-[minmax(13rem,0.9fr)_minmax(0,2.1fr)]">
      <nav aria-label="已确认故障清单" className="min-w-0 rounded-[9px] border border-card-border bg-card p-3">
        <h3 className="ai-section-title mb-2 px-1">问题清单</h3>
        <ul className="space-y-2">{ordered.map(({ step, f, index }) => <li key={index}>
          <button type="button" aria-pressed={index === active.index} aria-controls="active-root-cause"
            onClick={() => onSelect(index)} className={`w-full min-w-0 rounded-md border px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-primary ${
              index === active.index ? 'border-primary-border bg-primary-subtle' : 'border-card-border bg-card hover:bg-background-secondary'}`}>
            <span className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground-secondary">
              <span className={`min-w-0 text-sm font-semibold text-foreground ${quoteClass}`}>{modeLabel(f.fm_type, names)}</span>
              <span className="whitespace-nowrap">步骤 {step}</span>
              <span className={`${chip} whitespace-nowrap ${severityClass(f.level)}`}>严重度 {f.level}</span>
            </span>
            <span className={`block text-xs leading-relaxed text-foreground-secondary ${quoteClass}`}>{f.name}</span>
          </button>
        </li>)}</ul>
      </nav>
      <FindingReport key={active.index} {...active} trajectory={trajectory} names={names} onStep={onStep}
        nodes={developmentNodes && Object.hasOwn(developmentNodes, active.f.fm_type) ? developmentNodes[active.f.fm_type] : undefined} />
    </div>}
  </section>;
}

function FindingReport({ f, index, trajectory, names, onStep, nodes }: {
  f: Finding; index: number; trajectory?: Artifacts['trajectory']; names: ModeNames;
  onStep: (step: number) => void;
  nodes?: DevelopmentCatalog[string];
}) {
  const faultModePath = modePath(f.fm_type, names);
  const events = trajectory?.events ?? [];
  const eventsById = new Map(events.map(event => [event.event_id, event.step_index]));
  const eventSteps = new Set(events.map(event => event.step_index));
  const summary = f.summary ?? [...new Set([f.development.manifestation.note, f.development.root_cause?.note]
    .map(note => note?.trim()).filter(Boolean))];
  const roleRows = developmentRoles.map(([kind, label]) => ({ point: f.development[kind], label }));
  const otherRows = (f.development.additional_points ?? []).map(point => {
    const definition = nodes && Object.hasOwn(nodes, point.kind) ? nodes[point.kind] : undefined;
    return { point, label: definition?.label ?? (point.kind === 'progression' ? '发展节点' : point.kind),
      category: definition?.category };
  }).reverse();
  return <div id="active-root-cause" className="min-w-0 space-y-3">
    <article id={'finding-' + index} className={`${reportCard} divide-y divide-border`}>
      <header className="space-y-3 px-4 py-4 sm:px-5">
        <h4 className={`text-base font-semibold leading-snug ${quoteClass}`}>{f.name}</h4>
        {!!summary.length && <p className={reportText}>{summary.join(' ')}</p>}
        <div className="flex flex-wrap gap-2 text-foreground-secondary">
          <span className={`${chip} ${severityClass(f.level)}`}>严重度 {f.level}</span>
          <span className={`${chip} bg-background-secondary`}>可信度 {f.confidence}</span>
          {f.silent && <span className={`${chip} bg-background-secondary`}>静默故障</span>}
          {f.lifecycle === 'recurred' && <span className={`${chip} bg-warning-subtle`}>反复出现</span>}
          {f.lifecycle === 'repaired' && <span className={`${chip} bg-success-subtle`}>已修复</span>}
        </div>
      </header>
      <section className={reportSection}>
        <h5 className="font-semibold">故障模式</h5>
        <ol aria-label="故障模式层级" className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">
          {faultModePath.map((label, index) => <li key={index} className="flex min-w-0 items-center gap-2">
            {index > 0 && <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-foreground-muted" />}
            <span className={index === faultModePath.length - 1 ? `${chip} min-w-0 bg-background-secondary ${quoteClass}` : 'text-foreground-secondary'}>{label}</span>
          </li>)}
        </ol>
      </section>
      <section className={reportSection}>
        <h5 className="font-semibold">发展过程</h5>
        <DevelopmentList rows={roleRows} label="故障发展反推顺序" highlighted steps={eventSteps} onStep={onStep} />
      </section>
      <section className={reportSection}>
        <h5 className="font-semibold">修复与复测</h5>
        <div>
          {!!f.fix.actions?.length && <section className="mb-4 space-y-2 border-b border-border pb-4">
            <h6 className={reportSubheading}>建议修复</h6>
            <ol className="list-decimal space-y-2.5 pl-6 marker:font-medium marker:text-foreground-secondary">
              {f.fix.actions.map(({ dimension, action }, index) => <li key={index} className={reportText}>
                <span className={`${reportChip} mr-1.5`}>{fixDimensionLabels[dimension]}</span>{' '}{action}
              </li>)}
            </ol>
          </section>}
          <section className="space-y-2">
            <h6 className={reportSubheading}>复测通过标准</h6>
            <p className={reportText}>{f.fix.verification}</p>
          </section>
        </div>
      </section>
    </article>
    <details className={`${reportCard} group/more`}>
      <summary className={`${stepLink} mx-4 my-2 flex min-h-7 w-fit cursor-pointer list-none items-center gap-1 sm:mx-5 [&::-webkit-details-marker]:hidden`}>
        <ChevronRight aria-hidden="true" className="size-3 shrink-0 group-open/more:rotate-90" />
        更多信息
      </summary>
      <div className="divide-y divide-border border-t border-border">
        {!!otherRows.length && <section className={reportSection}>
          <h5 className="font-semibold">补充发展节点</h5>
          <DevelopmentList rows={otherRows} label="补充发展节点反推顺序" steps={eventSteps} onStep={onStep} />
        </section>}
        {!!f.impacts?.length && <section className={reportSection}>
          <h5 className="font-semibold">故障影响</h5>
          <ul className={reportList}>
            {f.impacts.map((impact, i) => <li key={i} className={reportItem}>
              <p className={reportText}>
                <span className={`mr-2 ${impact.kind === 'risk' ? `${chip} bg-warning-subtle text-[var(--tag-amber-fg)]` : reportChip}`}>
                  {impact.kind === 'risk' ? '潜在风险' : '已证实'}
                </span>
                {impact.summary}
              </p>
              <details>
                <summary className={`${stepLink} w-fit cursor-pointer`}>影响证据 {impact.evidence.length} 条</summary>
                <div className="mt-2"><EvidenceList evidence={impact.evidence} steps={eventsById} onStep={onStep} /></div>
              </details>
            </li>)}
          </ul>
        </section>}
        <section className={reportSection}>
          <h5 className="font-semibold">判定依据</h5>
          <EvidenceList evidence={f.evidence} steps={eventsById} onStep={onStep} />
        </section>
      </div>
    </details>
  </div>;
}

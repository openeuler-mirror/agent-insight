'use client';
import { ChevronRight, CircleCheck } from 'lucide-react';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';
import { useDiagnosisProject } from '@/lib/modules/diagnosis/project-context';
import type { DiagnosisSkillGroup } from '@/lib/modules/diagnosis/diagnosis-navigation';
import { DiagnosisSkillSuggestions } from '../DiagnosisSkillSuggestions';
import type { DiagnosisReportSection } from '../../../../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import type { BadgeTone, EvidenceQuote, ReportBlock, WorkbenchReport } from '@/lib/modules/diagnosis/workbench-model';
export const severityColors: Record<string, string> = { 高: 'bg-error-subtle', 中: 'bg-warning-subtle', 低: 'bg-background-tertiary' };
const tones: Record<BadgeTone, string> = { error: 'bg-error-subtle', warning: 'bg-warning-subtle', success: 'bg-success-subtle', neutral: 'bg-background-secondary', tertiary: 'bg-background-tertiary' };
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
function EvidenceList({ quotes, onStep }: {
    quotes: EvidenceQuote[];
    onStep(step: number): void;
}) {
    const ui = useDiagnosisText();
    return <ul className={reportList}>{quotes.map(({ quote, explanation, step, href }, index) => {
            const jump = step !== undefined ? <button type="button" className={`${stepLink} ml-2 whitespace-nowrap`} onClick={() => onStep(step)}>{ui('diagnosis.workbench.ba01503dfb')}{ui.label(step)}</button> : href ? <Link className={`${stepLink} ml-2`} href={href}>{ui('diagnosis.workbench.evidence')}</Link> : undefined;
            return <li key={index} className={reportItem}>
      {explanation && <p className={reportText}>{ui.label(explanation)}{jump}</p>}
      <blockquote className={reportQuote}>{ui.label(quote)}{!explanation && jump}</blockquote>
    </li>;
        })}</ul>;
}
export function DiagnosisReportSections({ sections }: {
    sections: DiagnosisReportSection[];
}) {
    return <>{sections.map((section, index) => <section key={index} className={reportSection}>
    {section.title && <h5 className="font-semibold">{section.title}</h5>}
    {section.type === 'markdown' && <div className="prose prose-sm max-w-none break-words"><ReactMarkdown remarkPlugins={[remarkGfm]}>{section.content}</ReactMarkdown></div>}
    {section.type === 'metrics' && <dl className="flex flex-wrap gap-3">{section.values.map((value, i) => <div key={i} className="rounded-md bg-background-secondary p-3"><dt className="text-xs text-foreground-muted">{value.label}</dt><dd className="font-mono text-lg">{value.value}</dd></div>)}</dl>}
    {section.type === 'table' && <div className="overflow-auto"><table className="w-full text-left text-sm"><thead><tr>{section.columns.map((column, i) => <th key={i} className="border border-border p-2">{column}</th>)}</tr></thead><tbody>{section.rows.map((row, i) => <tr key={i}>{row.map((value, j) => <td key={j} className="border border-border p-2">{typeof value === 'object' ? JSON.stringify(value) : String(value ?? '')}</td>)}</tr>)}</tbody></table></div>}
    {section.type === 'evidence' && <ul className="space-y-2">{section.references.map((source, i) => <li key={i} className="break-all text-xs text-foreground-secondary">{source.traceId ? <Link className={stepLink} href={'/trace/' + encodeURIComponent(source.traceId)}>{source.traceId}</Link> : source.artifact.id} · {source.artifact.revision}</li>)}</ul>}
  </section>)}</>;
}
function RepairActions({ block, skillGroup }: {
    block: Extract<ReportBlock, { kind: 'fix' }>;
    skillGroup?: DiagnosisSkillGroup;
}) {
    const ui = useDiagnosisText();
    const projectId = useDiagnosisProject();
    const actions = block.actions;
    const suggestions = skillGroup ? actions.filter(action => action.dimension === 'skill') : [];
    const linked = suggestions.length > 0 || !!block.teamSuggestions?.length;
    const other = suggestions.length ? actions.filter(action => action.dimension !== 'skill') : actions;
    return <div className="divide-y divide-border">
      {skillGroup && suggestions.length > 0 && <div className="not-last:pb-4">
        <DiagnosisSkillSuggestions projectId={projectId} group={skillGroup} actions={suggestions.map(action => ui.label(action.text))} />
      </div>}
      {block.teamSuggestions?.map(({ group, actions }) => <div key={group.href} className="py-4 first:pt-0 last:pb-0">
        <DiagnosisSkillSuggestions projectId={projectId} group={group} actions={actions.map(action => ui.label(action))} />
      </div>)}
      {other.length > 0 && <section className="space-y-2 pt-4 first:pt-0">
        {linked && <h6 className={reportSubheading}>{ui('diagnosis.runParity.otherRepairs')}</h6>}
        {block.needsTeamEvidence && <p role="status" className="text-xs text-foreground-secondary">
          {ui('diagnosis.team.unlinkedAdvice')}
        </p>}
        <ol className={other.length > 1 ? 'list-decimal space-y-2.5 pl-6 marker:font-medium marker:text-foreground-secondary' : ''}>
          {other.map((action, index) => <li key={index} className={reportText}>
            {action.label && <span className={`${reportChip} mr-1.5`}>{ui.label(action.label)}</span>}{ui.label(action.text)}
          </li>)}
        </ol>
      </section>}
    </div>;
}
function Block({ block, onStep, skillGroup }: {
    block: ReportBlock;
    onStep(step: number): void;
    skillGroup?: DiagnosisSkillGroup;
}) {
    const ui = useDiagnosisText();
    switch (block.kind) {
        case 'text': return <p className={reportText}>{ui.label(block.content)}</p>;
        case 'breadcrumbs': return <ol aria-label={block.label} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs">{block.items.map((label, index) => <li key={index} className="flex min-w-0 items-center gap-2">{index > 0 && <ChevronRight aria-hidden="true" className="size-3 shrink-0 text-foreground-muted"/>}<span className={index === block.items.length - 1 ? `${chip} min-w-0 bg-background-secondary ${quoteClass}` : 'text-foreground-secondary'}>{ui.label(label)}</span></li>)}</ol>;
        case 'timeline': return <ol aria-label={block.label} className="ml-1.5 border-l border-card-border">{block.rows.map((row, index) => <li key={index} className="relative pb-4 pl-4 last:pb-0">
      <span aria-hidden="true" className={`absolute -left-1 top-1.5 size-2 rounded-full ${block.highlighted ? 'bg-error' : 'bg-foreground-muted'}`}/>
      <div className="flex flex-wrap items-center gap-2 font-medium">{ui.label(row.label)}
        {row.step !== undefined && (row.linked ? <button type="button" className={stepLink} onClick={() => onStep(row.step!)}>{ui('diagnosis.workbench.54a7e2e458')}{ui.label(row.step)}</button> : <span className="text-xs text-foreground-secondary">{ui('diagnosis.workbench.54a7e2e458')}{ui.label(row.step)}</span>)}
        {row.category && row.category !== row.label && <span className={reportChip}>{ui.label(row.category)}</span>}
      </div><p className={`mt-1 text-sm leading-relaxed text-foreground-secondary ${quoteClass}`}>{ui.label(row.note)}</p>
    </li>)}</ol>;
        case 'fix': return <RepairActions block={block} skillGroup={skillGroup}/>;
        case 'evidence': return <EvidenceList quotes={block.quotes} onStep={onStep}/>;
        case 'impacts': return <ul className={reportList}>{block.items.map((impact, index) => <li key={index} className={reportItem}>
      <p className={reportText}><span className={`mr-2 ${impact.risk ? `${chip} bg-warning-subtle text-[var(--tag-amber-fg)]` : reportChip}`}>{impact.label}</span>{ui.label(impact.summary)}</p>
      <details><summary className={`${stepLink} w-fit cursor-pointer`}>{ui('diagnosis.workbench.b3ad734182')}{ui.label(impact.evidence.length)} {ui('diagnosis.workbench.bce2ef6151')}</summary><div className="mt-2"><EvidenceList quotes={impact.evidence} onStep={onStep}/></div></details>
    </li>)}</ul>;
        case 'sections': return <DiagnosisReportSections sections={block.sections}/>;
    }
}
export function DiagnosisFindingReport({ report, selected, onSelect, onStep }: {
    report: WorkbenchReport;
    selected?: number;
    onSelect(index: number): void;
    onStep(step: number): void;
}) {
    const ui = useDiagnosisText();
    const projectId = useDiagnosisProject();
    const active = report.findings.find(finding => finding.index === selected) ?? report.findings[0];
    const guidance = active?.skillGroup?.suggestions.find(item => item.findingIndex === active.index)?.guidance;
    return <section aria-label={report.title} className="@container space-y-4">
    {!!report.introduction?.length && <div className={`${reportCard} divide-y divide-border`}><DiagnosisReportSections sections={report.introduction}/></div>}
    {!active ? report.empty && <section className="flex items-start gap-3 rounded-[9px] border border-card-border p-4" aria-label={ui('diagnosis.workbench.019938264d')}><CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-success"/><div><h3 className="font-semibold">{report.empty.title}</h3><p className="mt-1 text-sm text-foreground-secondary">{report.empty.description}</p></div></section> : <div className="grid min-w-0 items-start gap-4 @min-[760px]:grid-cols-[minmax(13rem,0.9fr)_minmax(0,2.1fr)]">
      <nav aria-label={report.listLabel} className="min-w-0 rounded-[9px] border border-card-border bg-card p-3"><h3 className="ai-section-title mb-2 px-1">{ui('diagnosis.workbench.803c4b3520')}</h3>
        <ul className="space-y-2">{report.findings.map(finding => <li key={finding.index}><button type="button" aria-pressed={finding.index === active.index} aria-controls="active-root-cause" onClick={() => onSelect(finding.index)} className={`w-full min-w-0 rounded-md border px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-primary ${finding.index === active.index ? 'border-primary-border bg-primary-subtle' : 'border-card-border bg-card hover:bg-background-secondary'}`}>
          <span className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-foreground-secondary"><span className={`min-w-0 text-sm font-semibold text-foreground ${quoteClass}`}>{ui.label(finding.category)}</span>{finding.step !== undefined && <span className="whitespace-nowrap">{ui('diagnosis.workbench.54a7e2e458')}{ui.label(finding.step)}</span>}{finding.severity && <span className={`${chip} whitespace-nowrap ${tones[finding.severity.tone]}`}>{finding.severity.label}</span>}</span>
          <span className={`block text-xs leading-relaxed text-foreground-secondary ${quoteClass}`}>{ui.label(finding.name)}</span>
          {report.findings.length > 1 && finding.skillGroup && <span className="mt-1.5 block text-xs font-medium text-primary [overflow-wrap:anywhere]">
            {finding.skillGroup.name} v{finding.skillGroup.version}
          </span>}
        </button></li>)}</ul>
      </nav>
      <div id="active-root-cause" key={active.index} className="min-w-0 space-y-3">
        <article id={'finding-' + active.index} className={`${reportCard} divide-y divide-border`}>
          <header className="space-y-3 px-4 py-4 sm:px-5"><h4 className={`text-base font-semibold leading-snug ${quoteClass}`}>{ui.label(active.name)}</h4>{!!active.summary.length && <p className={reportText}>{ui.label(active.summary.join(' '))}</p>}
            {!!active.badges.length && <div className="flex flex-wrap gap-2 text-foreground-secondary">{active.badges.map((badge, index) => <span key={index} className={`${chip} ${tones[badge.tone]}`}>{badge.label}</span>)}</div>}
          </header>
          {active.sections.map(({ title, block }, index) => <section key={index} className={reportSection}>
            {!(block.kind === 'fix' && (block.teamSuggestions?.length || active.skillGroup && block.actions.some(action => action.dimension === 'skill'))) &&
              <h5 className="font-semibold">{title}</h5>}
            <Block block={block} onStep={onStep} skillGroup={active.skillGroup}/>
          </section>)}
          {active.skillGroup && !active.sections.some(section => section.block.kind === 'fix' &&
            (!active.skillGroup?.member || section.block.actions.some(action => action.dimension === 'skill'))) && <div className={reportSection}>
            <DiagnosisSkillSuggestions projectId={projectId} group={active.skillGroup}
              actions={guidance && !active.summary.join('\n').includes(guidance) ? [guidance] : []} />
          </div>}
        </article>
        {!!active.more.length && <details className={`${reportCard} group/more`}><summary className={`${stepLink} mx-4 my-2 flex min-h-7 w-fit cursor-pointer list-none items-center gap-1 sm:mx-5 [&::-webkit-details-marker]:hidden`}><ChevronRight aria-hidden="true" className="size-3 shrink-0 group-open/more:rotate-90"/>{ui('diagnosis.workbench.e0d46e789f')}</summary><div className="divide-y divide-border border-t border-border">{active.more.map((section, index) => <section key={index} className={reportSection}><h5 className="font-semibold">{section.title}</h5><Block block={section.block} onStep={onStep}/></section>)}</div></details>}
      </div>
    </div>}
    {report.additional && <details className={`${reportCard} group/more`}><summary className={`${stepLink} mx-4 my-2 flex min-h-7 w-fit cursor-pointer list-none items-center gap-1 sm:mx-5 [&::-webkit-details-marker]:hidden`}><ChevronRight aria-hidden="true" className="size-3 shrink-0 group-open/more:rotate-90"/>{ui('diagnosis.protocol.details')}</summary><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-border p-4 text-xs">{JSON.stringify(report.additional, null, 2)}</pre></details>}
  </section>;
}

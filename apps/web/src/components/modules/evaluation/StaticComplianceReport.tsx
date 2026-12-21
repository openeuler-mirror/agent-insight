'use client';

import { AlertTriangle, Check, ChevronRight, Minus, X } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import type { StaticEvaluation } from '@/lib/api/modules/evaluation/specialized-evaluation';
import type { WorkbenchStaticEvaluation } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { cn } from '@/lib/shared/utils';

export const staticCriteria = [
  { key: 'purpose', covered: false },
  { key: 'structure', covered: true },
  { key: 'instruction', covered: false },
  { key: 'consistency', covered: false },
  { key: 'security', covered: true },
  { key: 'robustness', covered: false },
] as const;

type Evaluation = NonNullable<WorkbenchStaticEvaluation['evaluation']>;
type Issue = Evaluation['issues'][number];
type Severity = keyof StaticEvaluation['severityHistogram'];

const copy = 'evaluation.skillStatic.';
const severities = ['high', 'medium', 'low'] as const;
const severityStyles: Record<Severity, string> = {
  high: 'bg-error-subtle text-error',
  medium: 'bg-warning-subtle text-warning',
  low: 'bg-background-secondary text-foreground-secondary',
};
const severityCountStyles: Record<Severity, string> = {
  high: 'border-error-border text-error',
  medium: 'border-warning-border text-warning',
  low: 'border-success-border text-success',
};

function scoreTone(score: number) {
  return score >= 80 ? 'text-success' : score >= 50 ? 'text-warning' : 'text-error';
}

function FindingCard({ issue }: { issue: Issue }) {
  const { t } = useI18n();
  const severity = severities.find(value => value === issue.severity);
  const fields = [
    { label: 'findingEvidence', value: issue.evidence },
    { label: 'findingReason', value: issue.reasoning },
    { label: 'findingSuggestion', value: issue.suggestedFix },
  ].filter(field => field.value?.trim());

  return <li className="rounded-md border border-border bg-card px-3 py-3 text-xs">
    <div className="flex flex-wrap items-start gap-2">
      <strong className="min-w-0 flex-1 break-words font-medium">{issue.summary}</strong>
      {severity && <span className={cn('rounded px-1.5 py-0.5 text-[11px]', severityStyles[severity])}>{t(copy + severity)}</span>}
    </div>
    {fields.length > 0 && <dl className="mt-2 space-y-2">
      {fields.map(field => <div key={field.label}>
        <dt className="font-medium text-foreground-secondary">{t(copy + field.label)}</dt>
        <dd className="mt-0.5 whitespace-pre-wrap break-words leading-5 text-foreground-muted">{field.value}</dd>
      </div>)}
    </dl>}
  </li>;
}

function StandardRow({ title, description, contribution, score, issues }: {
  title: string;
  description?: string;
  contribution?: number;
  score?: number;
  issues: Issue[];
}) {
  const { t } = useI18n();
  const highest = severities.find(value => issues.some(issue => issue.severity === value));
  const passed = score !== undefined && score >= 80 && !issues.length;
  const failed = score !== undefined && score < 80;
  const Icon = passed ? Check : failed ? X : issues.length ? AlertTriangle : Minus;
  const tone = passed ? 'text-success' : failed ? 'text-error' : issues.length ? 'text-warning' : 'text-foreground-muted';
  const head = <span className="flex min-w-0 items-start gap-2 px-4 py-3 sm:items-center sm:gap-3">
    <Icon className={cn('mt-0.5 size-4 shrink-0 sm:mt-0', tone)} aria-hidden />
    <span className="min-w-0 flex-1">
      <span className="block break-words text-xs font-semibold">{title}</span>
      {description && <span className="mt-0.5 block text-xs leading-5 text-foreground-muted">{description}</span>}
    </span>
    <span className="shrink-0 text-right text-[11px] tabular-nums text-foreground-secondary">
      {contribution !== undefined && <span className="block">{t(copy + 'contribution', { score: contribution })}</span>}
      {score === undefined && description && <span className="block">{t(copy + 'unassessed')}</span>}
      {issues.length > 0 || score !== undefined
        ? <span className="block">{issues.length ? t(copy + 'issueCount', { count: issues.length }) : t(copy + 'noIssues')}</span> : null}
    </span>
    {highest && <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[11px]', severityStyles[highest])}>{t(copy + highest)}</span>}
    {issues.length > 0 && <ChevronRight className="size-4 shrink-0 text-foreground-muted group-open:rotate-90" aria-hidden />}
  </span>;

  return issues.length ? <details className="group border-b border-border bg-card last:border-0">
    <summary className="cursor-pointer list-none hover:bg-background-secondary [&::-webkit-details-marker]:hidden">{head}</summary>
    <ul className="space-y-2 border-t border-border bg-background-secondary p-3">
      {issues.map(issue => <FindingCard key={issue.id} issue={issue} />)}
    </ul>
  </details> : <div className="border-b border-border bg-card last:border-0">{head}</div>;
}

export function StaticComplianceReport({ summary, evaluation }: { summary: StaticEvaluation; evaluation?: Evaluation }) {
  const { t } = useI18n();
  const scores = evaluation?.scores.scores ?? summary.l2Scores?.scores;
  const comments = evaluation?.scores.comments ?? summary.l2Scores?.comments;
  const maximum = evaluation?.scores.maximum ?? summary.l2Scores?.maximum ?? 100;
  const asPercentage = (score: number) => 100 * score / maximum;
  const issues = evaluation?.issues ?? [];
  const groups = staticCriteria.map(criterion => {
    const score = scores?.[criterion.key];
    return { ...criterion, score: typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= maximum ? score : undefined,
      issues: issues.filter(issue => issue.dimension === criterion.key) };
  });
  const scored = groups.flatMap(group => group.score === undefined ? [] : [{ ...group, score: group.score }]);
  const contribution = (score: number) => asPercentage(score) / scored.length;
  const total = scored.length ? Math.round(scored.reduce((sum, group) => sum + contribution(group.score), 0)) : null;
  const weak = scored.filter(group => group.score < maximum).sort((left, right) => left.score - right.score);
  const otherScores = Object.entries(scores ?? {}).filter(([key]) => !staticCriteria.some(criterion => criterion.key === key));
  const other = issues.filter(issue => !staticCriteria.some(criterion => criterion.key === issue.dimension));

  return <section className="min-w-0 space-y-4" aria-label={t(copy + 'report')}>
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
      <div>
        <h3 className="text-xs font-semibold text-foreground-muted">{t(copy + 'overallScore')}</h3>
        <p className="mt-1 flex items-baseline gap-2">
          <strong className={cn('text-[44px] font-extrabold leading-none tracking-tight tabular-nums', total === null ? 'text-foreground-muted' : scoreTone(total))}>{total ?? '—'}</strong>
          <span className="text-sm text-foreground-muted">/ 100</span>
        </p>
      </div>
      <p className="text-xs text-foreground-muted">{t(copy + 'scoreExplanation')}</p>
    </section>
    <section className="grid gap-6 rounded-lg border border-border bg-card px-5 py-[18px] md:grid-cols-2 md:items-center">
      <div className="flex min-h-24 w-full min-w-0 max-w-[500px] items-center justify-center justify-self-center px-4 text-sm text-foreground-muted md:min-h-[400px]">
        {scored.length >= 3 || otherScores.length > 0 ? <dl className="w-full space-y-1">
          {scored.map(group => <div className="flex justify-between gap-3" key={group.key}>
            <dt>{t(copy + group.key + 'Title')}</dt><dd>{group.score} / {maximum}</dd>
          </div>)}
          {otherScores.map(([key, score]) => <div className="flex justify-between gap-3" key={key}>
            <dt className="min-w-0 break-words">{key}</dt><dd>{score}</dd>
          </div>)}
        </dl> : <span className="text-center">{t(scored.length ? copy + 'limitedDimensions' : copy + 'noDimensionScores', { count: scored.length })}</span>}
      </div>
      <div className="w-full min-w-0 max-w-80 space-y-3.5 md:justify-self-center">
        <h3 className="sr-only">{t(copy + 'dimensions')}</h3>
        <p className="text-sm text-foreground-secondary">{t(copy + 'assessed', { count: scored.length, total: groups.length, issues: summary.issuesCount })}</p>
        <div className="flex flex-wrap gap-2.5">
          {severities.map(severity => <span key={severity} className={cn('min-w-[62px] rounded-md border bg-background-secondary px-3.5 py-1.5 text-center', severityCountStyles[severity])}>
            <strong className="block text-lg leading-none tabular-nums">{summary.severityHistogram[severity]}</strong>
            <span className="text-[11px] text-foreground-muted">{t(copy + severity)}</span>
          </span>)}
        </div>
        {weak.length > 0 && <div className="border-t border-dashed border-border pt-3">
          <h4 className="text-xs font-medium text-foreground-secondary">{t(copy + 'weakDimensions')}</h4>
          <ul className="mt-1 space-y-1 text-xs">
            {weak.map(item => <li key={item.key} className="flex flex-wrap items-center gap-2">
              <span className={scoreTone(asPercentage(item.score))}>{t(copy + item.key + 'Title')}</span>
              <strong className="tabular-nums">{item.score} / {maximum}</strong>
              {item.issues.length > 0 && <span className="text-foreground-muted">· {t(copy + 'issueCount', { count: item.issues.length })}</span>}
            </li>)}
          </ul>
        </div>}
      </div>
      {comments && <ul className="space-y-1 text-xs text-foreground-secondary sm:col-span-2">
        {Object.entries(comments).map(([key, value]) => <li key={key} className="break-words">{value}</li>)}
      </ul>}
    </section>
    {evaluation && (issues.length ? <section className="overflow-hidden rounded-lg border border-border bg-card">
      <header className="flex flex-wrap justify-between gap-2 border-b border-border bg-background-secondary px-4 py-3">
        <h3 className="text-sm font-semibold">{t(copy + 'standards')}</h3>
        <p className="text-xs text-foreground-muted">{t(copy + 'findingsHelp')}</p>
      </header>
      {groups.map(group => <StandardRow key={group.key} title={t(copy + group.key + 'Title')}
        description={t(copy + group.key + 'Description')} issues={group.issues}
        score={group.score === undefined ? undefined : asPercentage(group.score)}
        contribution={group.score === undefined ? undefined : Number(contribution(group.score).toFixed(1))} />)}
      {other.length > 0 && <StandardRow title={t(copy + 'otherFindings')} issues={other} />}
    </section> : evaluation.status !== 'failed' && <p className="rounded-lg border border-border bg-card p-6 text-center text-sm text-foreground-muted">
      {t(copy + 'noFindings')}
    </p>)}
  </section>;
}

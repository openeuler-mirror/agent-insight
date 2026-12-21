'use client';

import { Activity, ArrowRight, FlaskConical, GitCompareArrows, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import { createSpecializedEvaluationApi } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { createTrajectoryEvaluationApi } from '@/lib/api/modules/evaluation/trajectory-evaluation';
import { errorMessage } from '@/lib/shared/errors/api-request';

const evaluation = createSpecializedEvaluationApi();
const trajectory = createTrajectoryEvaluationApi();
const sections = ['static', 'trigger', 'cases', 'compare'] as const;
type Section = typeof sections[number];
type Summary = { value: string } | { error: string };
const icons = { static: ShieldCheck, trigger: Activity, cases: FlaskConical, compare: GitCompareArrows };

export function SkillEvaluationOverview({ projectId, skill, version, onStatic }: {
  projectId: string; skill: string; version: number; onStatic: () => void;
}) {
  const { t, localeTag } = useI18n();
  const [summaries, setSummaries] = useState<Partial<Record<Section, Summary>>>({});
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    const percent = (value: number) => value.toLocaleString(localeTag, { style: 'percent', maximumFractionDigits: 1 });
    const requests: Record<Section, Promise<Summary>> = {
      static: evaluation.staticSummary(projectId, skill, version, signal).then(({ latest }) =>
        ({ value: latest ? t('evaluation.skillOverview.issueCount', { count: latest.issuesCount }) : '' })),
      trigger: evaluation.triggerRuns(projectId, skill, version, signal).then(({ runs }) => {
        const latest = runs.find(run => run.status === 'done' && run.passRate !== null);
        return { value: latest?.passRate != null ? percent(latest.passRate) : '' };
      }),
      cases: trajectory.runs(projectId, 'experiment', { skillName: skill, skillVersion: version, offset: 0 }, signal).then(({ runs }) =>
        ({ value: runs.length ? t('evaluation.skillOverview.taskCount', { count: runs.length }) : '' })),
      compare: evaluation.grayscaleTasks(projectId, signal).then(({ items }) => {
        const tasks = items.filter(task => task.skillName === skill && task.skillVersion === version);
        return { value: tasks.length ? t('evaluation.skillOverview.taskCount', { count: tasks.length }) : '' };
      }),
    };
    for (const section of sections) void requests[section].then(
      value => { if (!signal.aborted) setSummaries(previous => ({ ...previous, [section]: value })); },
      error => { if (!signal.aborted) setSummaries(previous => ({ ...previous, [section]: { error: errorMessage(error) } })); },
    );
    return () => request.abort();
  }, [projectId, skill, version, localeTag, t]);

  const scope = new URLSearchParams({ skill, version: String(version) });
  const links = {
    trigger: '/skill-eval/trigger/' + encodeURIComponent(skill) + '?version=' + version,
    cases: '/skill-eval/trajectory?' + scope,
    compare: '/skill-eval/grayscale?' + scope,
  };
  return <section className="space-y-3.5">
    <h2 className="sr-only">{t('evaluation.skillOverview.title')}</h2>
    <div className="grid gap-3.5 md:grid-cols-2 xl:grid-cols-4">
      {sections.map(key => {
        const Icon = icons[key];
        const summary = summaries[key];
        const title = t('evaluation.skillOverview.' + key);
        const action = <>{t('evaluation.experimentAnalytics.details')} <ArrowRight size={13} /></>;
        return <section key={key} className="flex min-h-40 flex-col rounded-xl border border-border bg-card p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Icon size={16} className="text-primary" />{title}</h3>
          <p className="mt-2 text-xs text-foreground-secondary">{t('evaluation.skillOverview.' + key + 'Description')}</p>
          {summary && 'error' in summary ? <p className="mt-2 break-words text-xs text-error" role="alert">{summary.error}</p>
            : <p className="mt-2 font-semibold tabular-nums">{summary?.value || (summary ? '—' : t('common.loading'))}</p>}
          <div className="mt-auto pt-3 text-right">
            {key === 'static' ? <button type="button" className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline" onClick={onStatic}>{action}</button>
              : <Link href={links[key]} className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">{action}</Link>}
          </div>
        </section>;
      })}
    </div>
  </section>;
}

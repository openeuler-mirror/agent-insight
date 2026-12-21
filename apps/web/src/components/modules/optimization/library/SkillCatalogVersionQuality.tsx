'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import type { SkillVersionStatistics } from '@/lib/api/modules/optimization/optimization';
import { createSpecializedEvaluationApi, type StaticEvaluation } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { cn } from '@/lib/shared/utils';

const evaluationApi = createSpecializedEvaluationApi();
const summaryParallelism = 4;
const emptySummaries = new Map<number, StaticEvaluation | null>();

export function useCatalogVersionEvaluations(projectId: string, name: string, versionKey: string) {
  const key = JSON.stringify([projectId, name, versionKey]);
  const [state, setState] = useState<{ key: string; summaries: Map<number, StaticEvaluation | null> }>();

  useEffect(() => {
    if (!versionKey) return;
    const controller = new AbortController();
    const { signal } = controller;
    const versions = versionKey.split(',').map(Number);
    let next = 0;

    async function readSummaries() {
      while (next < versions.length && !signal.aborted) {
        const version = versions[next++];
        try {
          const { latest } = await evaluationApi.staticSummary(projectId, name, version, signal);
          if (!signal.aborted) setState(current => ({
            key, summaries: new Map(current?.key === key ? current.summaries : undefined).set(version, latest),
          }));
        } catch {
          if (signal.aborted) return;
        }
      }
    }

    for (let index = 0; index < Math.min(summaryParallelism, versions.length); index++) void readSummaries();
    return () => controller.abort();
  }, [key, name, projectId, versionKey]);

  return state?.key === key ? state.summaries : emptySummaries;
}

function completedSeverity(summary: StaticEvaluation | null | undefined) {
  return summary?.status === 'completed' ? summary.severityHistogram : undefined;
}

function healthScore(summary: StaticEvaluation | null | undefined) {
  const severity = completedSeverity(summary);
  if (!severity) return;
  if (severity.high > 1) return 25;
  if (severity.high === 1 || severity.medium > 3) return 50;
  return severity.medium >= 2 ? 75 : 100;
}

export function CatalogVersionHealth({ summary }: { summary?: StaticEvaluation | null }) {
  const { t } = useI18n();
  const score = healthScore(summary);
  if (score === undefined) return null;

  return <span title={t('skills.skillLibrary.versionHealthScore', { score })}
    className={cn('ml-auto rounded-full px-2 py-0.5 font-mono text-xs font-semibold',
      score >= 75 ? 'bg-success-subtle text-success' : score >= 50 ? 'bg-warning-subtle text-warning' : 'bg-error-subtle text-error')}>
    {score}
  </span>;
}

interface VersionQuality {
  version: number;
  summary?: StaticEvaluation | null;
  usage?: SkillVersionStatistics['usage'];
}

export function CatalogVersionQualityComparison({ before, after }: { before: VersionQuality; after: VersionQuality }) {
  const { t, localeTag } = useI18n();
  const base = before.usage;
  const target = after.usage;
  const older = completedSeverity(before.summary);
  const newer = completedSeverity(after.summary);
  const rows = [
    { key: 'compareHealth', base: healthScore(before.summary), target: healthScore(after.summary), suffix: '%', higherIsBetter: true },
    { key: 'compareHighIssues', base: older?.high, target: newer?.high, higherIsBetter: false },
    { key: 'compareMediumIssues', base: older?.medium, target: newer?.medium, higherIsBetter: false },
    { key: 'compareRecentCalls', base: base?.calls7d, target: target?.calls7d, higherIsBetter: true },
    { key: 'compareSuccessRate', base: base?.successRate, target: target?.successRate, suffix: '%', higherIsBetter: true },
    { key: 'compareP95Latency', base: base?.p95Latency, target: target?.p95Latency, suffix: 'ms', higherIsBetter: false },
  ];
  const format = (value: number | null | undefined, suffix: string) => value == null
    ? '—'
    : value.toLocaleString(localeTag, { maximumFractionDigits: 4 }) + suffix;

  return <section className="overflow-hidden rounded-md border border-border bg-card">
    <h4 className="border-b border-border px-3 py-2 text-sm font-medium">{t('skills.skillLibrary.compareQualityAndRuntime')}</h4>
    <table className="w-full table-fixed text-left text-xs">
      <thead className="sr-only">
        <tr>
          <th scope="col">{t('skills.skillLibrary.compareQualityAndRuntime')}</th>
          <th scope="col">v{before.version}</th>
          <th scope="col">v{after.version}</th>
          <th scope="col">{t('skills.skillLibrary.compareDelta')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => {
          const suffix = row.suffix ?? '';
          const delta = row.base == null || row.target == null ? 0 : row.target - row.base;
          const good = (delta > 0) === row.higherIsBetter;
          return <tr key={row.key} className="border-b border-border last:border-0">
            <th scope="row" className="break-words px-3 py-2 font-medium text-foreground-muted">{t(`skills.skillLibrary.${row.key}`)}</th>
            <td className="px-2 py-2 font-mono">{format(row.base, suffix)}</td>
            <td className="px-2 py-2 font-mono">{format(row.target, suffix)}</td>
            <td className={cn('px-2 py-2 font-mono font-medium', delta !== 0 && (good ? 'text-success' : 'text-error'))}>
              {delta !== 0 && (delta > 0 ? '↑ ' : '↓ ') + format(Math.abs(delta), suffix)}
            </td>
          </tr>;
        })}
      </tbody>
    </table>
  </section>;
}

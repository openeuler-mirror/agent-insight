/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

import { useI18n } from '@/i18n/provider';
import type { ExperimentCaseRow } from '@/lib/api/modules/evaluation/experiment-management';
import type { ExperimentReport } from '@/lib/api/modules/evaluation/evaluation';

const progressTrack = 'block h-2 w-full appearance-none rounded-full bg-background-secondary [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-background-secondary [&::-webkit-progress-value]:rounded-full [&::-moz-progress-bar]:rounded-full';

function progressFill(finished: boolean, failed: boolean) {
  if (!finished) return '[&::-webkit-progress-value]:bg-foreground-muted [&::-moz-progress-bar]:bg-foreground-muted';
  return failed ? '[&::-webkit-progress-value]:bg-error [&::-moz-progress-bar]:bg-error'
    : '[&::-webkit-progress-value]:bg-success [&::-moz-progress-bar]:bg-success';
}

function processed(row: ExperimentCaseRow) {
  return row.state === 'completed' || row.state === 'failed' || row.state === 'cancelled';
}

function triggerVerdict(value: string | undefined) {
  return value === 'trigger' || value === 'skip' ? value : undefined;
}

function triggerMetrics(rows: readonly ExperimentCaseRow[]) {
  let compared = 0;
  let correct = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const row of rows) {
    if (row.state !== 'completed') continue;
    const expected = triggerVerdict(row.expectedOutput);
    const actual = triggerVerdict(row.actualOutput);
    if (!expected || !actual) continue;
    compared += 1;
    if (expected === actual) correct += 1;
    else if (actual === 'trigger') falsePositives += 1;
    else falseNegatives += 1;
  }
  return { compared, correct, falsePositives, falseNegatives };
}

export function WorkbenchExperimentProgress({ report, cases, trigger, skillComparison, existingTraces }: {
  report: ExperimentReport;
  cases?: readonly ExperimentCaseRow[];
  trigger: boolean;
  skillComparison: boolean;
  existingTraces: boolean;
}) {
  const { t, localeTag } = useI18n();
  const { job } = report;
  if (!job) return null;

  const labels = 'skillWorkbench.workbenchExperimentResult.';
  const state = job.state;
  const settled = state === 'completed' || state === 'failed';
  // The report and the Case list can arrive on different polls while a run changes.
  const currentCases = cases?.length === job.totalCases && cases.filter(processed).length === job.completedCases
    ? cases : undefined;
  const metrics = trigger && settled && currentCases ? triggerMetrics(currentCases) : undefined;
  const accuracy = metrics?.compared
    ? (metrics.correct / metrics.compared).toLocaleString(localeTag, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })
    : '—';
  const traceCount = currentCases?.filter(row => Boolean(row.traceId)).length;
  const hasFailedCases = currentCases?.some(row => row.state === 'failed') ?? false;
  const outcomeKnown = state === 'failed' || (settled && currentCases !== undefined);
  const conclusion = state === 'completed' && hasFailedCases
    ? t(labels + 'completedWithFailures') : t('evaluation.experimentWorkspace.' + (state === 'cancelled' ? 'canceled' : state));
  const sides = skillComparison ? (['a', 'b'] as const).flatMap(side => {
    const rows = currentCases?.filter(row => row.comparisonSide === side) ?? [];
    if (!rows.length) return [];
    const versions = new Set(rows.map(row => row.comparisonVersion));
    const version = versions.size === 1 ? rows[0].comparisonVersion : undefined;
    const label = t(side === 'a' ? 'evaluation.grayscaleEvaluation.aControl' : 'evaluation.grayscaleEvaluation.bTreatment');
    return [{ side, label: version === undefined ? label : label + ' · v' + version, done: rows.filter(processed).length,
      total: rows.length, failed: rows.some(row => row.state === 'failed') }];
  }) : [];
  const cards = [
    { label: t(labels + (existingTraces ? 'traceReady' : 'caseProcessing')),
      value: (existingTraces ? traceCount ?? '—' : job.completedCases) + ' / ' + job.totalCases },
    ...(trigger ? [
      { label: t(labels + 'triggerAccuracy'), value: accuracy,
        hint: metrics && t(labels + 'decisionCoverage', { compared: metrics.compared, total: job.totalCases }) },
      { label: t(labels + 'triggerErrors'), value: metrics?.compared ? metrics.falsePositives + ' / ' + metrics.falseNegatives : '—' },
    ] : []),
    { label: t(labels + 'conclusion'), value: conclusion },
  ];

  return <>
    <dl className={`grid gap-3 sm:grid-cols-2 ${trigger ? 'lg:grid-cols-4' : ''}`}>
      {cards.map(({ label, value, hint }) => <div key={label} className="rounded-xl border border-border bg-card p-4">
        <dt className="text-sm text-foreground-muted">{label}</dt>
        <dd className="mt-2 break-words text-base font-semibold tabular-nums">{value}</dd>
        {hint && <dd className="mt-1 text-xs text-foreground-muted">{hint}</dd>}
      </div>)}
    </dl>
    <section aria-label={t(labels + 'progress')} className="rounded-xl border border-border bg-card">
      <h2 className="border-b border-border px-4 py-2.5 text-sm font-semibold">{t(labels + 'progress')}</h2>
      <div className="space-y-2 px-4 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
          <span>{t(labels + 'caseProcessing')}</span>
          <span className="font-medium tabular-nums">{job.completedCases} / {job.totalCases}</span>
        </div>
        {job.totalCases > 0 && <progress aria-label={t(labels + 'caseProcessing')}
          className={`${progressTrack} ${progressFill(outcomeKnown, state === 'failed' || hasFailedCases)}`} value={job.completedCases} max={job.totalCases} />}
        {!trigger && !existingTraces && traceCount !== undefined && traceCount > 0 && <p className="text-xs text-foreground-muted">
          {t(labels + 'traceReady')} · {traceCount} / {job.totalCases}
        </p>}
        <p className="text-xs text-foreground-muted">{t(labels + 'processedHint')}</p>
        {sides.length > 0 && <div className="grid gap-2 pt-2 sm:grid-cols-2">
          {sides.map(({ side, label, done, total, failed }) => <div key={side} className="space-y-2 rounded-md border border-border bg-background-secondary p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
              <span className="font-medium">{label}</span><span className="tabular-nums">{done} / {total}</span>
            </div>
            <progress aria-label={label} className={`${progressTrack} ${progressFill(done === total && state !== 'cancelled', failed)}`} value={done} max={total} />
          </div>)}
        </div>}
      </div>
    </section>
  </>;
}

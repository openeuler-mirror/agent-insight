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

import Link from 'next/link';
import { AlertTriangle, ArrowUpRight, Stethoscope } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { createExecutionDiagnosisApi } from '@/lib/api/modules/diagnosis/execution-diagnosis';
import type { QualityProblem, QualityReport } from '@/lib/api/modules/evaluation/evaluation-insights';
import { useEvaluationMutation } from './useEvaluationMutation';

const quality = 'evaluation.qualityInsights.';
const copy = quality + 'problemSummary.';
const diagnosis = createExecutionDiagnosisApi();
const colors = ['bg-warning', 'bg-primary', 'bg-success', 'bg-foreground-muted', 'bg-border-dark'];
const impactColors = { high: 'text-error', medium: 'text-warning', low: 'text-foreground-muted' };
const href = (id: string) => '/diagnosis?' + new URLSearchParams({ executionId: id });

function ProblemRow({ row, maxImpact }: { row: QualityProblem; maxImpact: number }) {
  const { t, localeTag } = useI18n();
  const affected = row.affectedDimensions?.map(dimension => t(quality + (dimension === 'error' ? 'errors' : dimension)));
  const error = row.source === '错误';
  const color = impactColors[row.severity];
  const count = row.relatedTraceCount ?? (row.exampleExecutionId ? 1 : 0);
  const format = (n: number) => n.toLocaleString(localeTag);

  return <li className="min-w-0 border-b border-border pl-0.5 last:border-b-0">
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
      <span className="min-w-0 break-words font-bold">{row.key === 'TRACE_EXECUTION_ERRORS' ? t(quality + 'traceExecutionErrors') : row.desc}</span>
      <span className={'rounded px-1.5 py-0.5 text-[10px] font-semibold ' + (error ? 'bg-error-subtle text-error' : 'bg-primary-subtle text-primary')}>
        {t(quality + (error ? 'sourceError' : 'sourceEvaluation'))}
      </span>
      {row.node && <span className="rounded bg-background-secondary px-1.5 py-0.5 text-[10px] text-foreground-secondary">
        {t(copy + 'node.' + row.node)}
      </span>}
    </div>
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-foreground-muted">
      {row.impact !== undefined && <span className={'h-1.5 min-w-16 max-w-40 flex-1 overflow-hidden rounded-full bg-background-secondary ' + color}
        role="meter" aria-label={t(copy + 'impact')} aria-valuemin={0} aria-valuemax={maxImpact} aria-valuenow={row.impact}>
        <span aria-hidden className="block h-full rounded-full bg-current" style={{ width: row.impact * 100 / maxImpact + '%' }} />
      </span>}
      <span className="font-semibold tabular-nums text-foreground-secondary">{t(copy + 'frequency', { count: format(row.frequency) })}</span>
      {row.cumulativePct !== undefined && <span>{t(copy + 'cumulative', { pct: format(row.cumulativePct) })}</span>}
      <span className="rounded bg-background-secondary px-1.5 py-0.5 font-medium text-foreground-secondary">{row.attribution}</span>
      <span className={'font-semibold ' + color}>{t(quality + row.severity)}</span>
      {!!affected?.length && <span>{affected.join(' / ')}</span>}
      {row.exampleExecutionId && <Link href={href(row.exampleExecutionId)} prefetch={false}
        className="inline-flex items-center gap-0.5 font-semibold text-primary hover:underline">
        {t(copy + 'related', { count: format(count) })}<ArrowUpRight aria-hidden size={12} />
      </Link>}
    </div>
    {row.suggestedFix && <p className="mt-1.5 break-words text-[11px] text-foreground-muted">{row.suggestedFix}</p>}
  </li>;
}

export function QualityProblemSummary({ projectId, report }: { projectId: string; report: QualityReport }) {
  const { t, localeTag } = useI18n();
  const [submitted, setSubmitted] = useState<'submitted' | 'cached'>();
  const mutation = useEvaluationMutation();
  const { problems, problemCounts } = report;
  const maxImpact = Math.max(1, ...problems.map(row => row.impact ?? 0));
  const nodes = report.errorNodeDistribution ?? [];
  const target = problems.find(row => row.source === '错误' && row.exampleExecutionId)?.exampleExecutionId ??
    problems.find(row => row.exampleExecutionId)?.exampleExecutionId;
  const format = (n: number) => n.toLocaleString(localeTag);

  return <section id="problems" className="scroll-mt-16 rounded-xl border border-border bg-card shadow-sm">
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-bold">
        <span className="grid size-6 place-items-center rounded-md bg-error-subtle text-error"><AlertTriangle aria-hidden size={14} /></span>
        {t(copy + 'title')}
      </h2>
      {problemCounts.total > 0 && <>
        <span className="rounded bg-error-subtle px-1.5 py-0.5 text-[10px] font-semibold text-error">
          {t(quality + 'sourceError')} {format(problemCounts.error)}
        </span>
        <span className="rounded bg-primary-subtle px-1.5 py-0.5 text-[10px] font-semibold text-primary">
          {t(quality + 'sourceEvaluation')} {format(problemCounts.eval)}
        </span>
      </>}
    </div>
    {!problems.length ? <p className="px-4 py-8 text-center text-xs text-foreground-muted">{t(quality + 'noIssuesForThisTimeRange')}</p> :
      <div className="grid gap-4 px-4 py-3 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <ol className="grid min-w-0 list-outside list-decimal gap-3 pl-4 text-xs text-foreground-secondary">
          {problems.slice(0, 8).map(row => <ProblemRow key={row.key} row={row} maxImpact={maxImpact} />)}
        </ol>
        <div className="min-w-0 space-y-3">
          <h3 className="text-xs font-bold text-foreground-secondary">{t(copy + 'nodes')}</h3>
          <div className="flex h-8 overflow-hidden rounded-lg bg-background-secondary" aria-hidden>
            {nodes.map((row, index) => <div key={row.node} className={'grid min-w-0 place-items-center overflow-hidden text-[10px] font-semibold text-background ' +
              colors[index % colors.length]} style={{ flexGrow: row.count, flexBasis: 0 }}>{row.pct >= 10 ? format(row.pct) + '%' : ''}</div>)}
          </div>
          {nodes.length ? <ul className="space-y-1.5">
            {nodes.map((row, index) => <li key={row.node} className="flex flex-wrap items-center gap-1.5 text-xs text-foreground-secondary">
              <span className={'size-2 shrink-0 rounded-sm ' + colors[index % colors.length]} aria-hidden />
              <span>{t(copy + 'node.' + row.node)}</span>
              <strong className="ml-auto tabular-nums">{t(copy + 'frequency', { count: format(row.count) })} · {format(row.pct)}%</strong>
            </li>)}
          </ul> : <p className="text-xs text-foreground-muted">{t(copy + 'noNodes')}</p>}
          {target && <div className="space-y-2 border-t border-border pt-3">
            <Button size="sm" variant="outline" disabled={mutation.busy || submitted !== undefined}
              onClick={() => void mutation.run(target, async (signal, key) => {
                const result = await diagnosis.run(projectId, target, false, key, signal);
                if (!signal.aborted) setSubmitted(result.cached ? 'cached' : 'submitted');
              })}><Stethoscope aria-hidden size={14} />{t(copy + (mutation.busy ? 'diagnosing' : 'diagnose'))}</Button>
            {submitted && <p className="flex flex-wrap gap-1.5 text-xs" role="status">
              {t(copy + submitted)}
              <Link href={href(target)} className="text-primary hover:underline" prefetch={false}>{t(copy + 'openDiagnosis')}</Link>
            </p>}
            {mutation.error && <p className="break-words text-xs text-error" role="alert">{mutation.error}</p>}
          </div>}
        </div>
      </div>}
  </section>;
}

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

import type { QualityMetric } from '@/lib/api/modules/evaluation/evaluation-insights';
import { useI18n } from '@/i18n/provider';
import { formatMetric } from '../../shared/feedback/InsightReadState';

const copy = 'evaluation.qualityInsights.';
const metricNames: Readonly<Record<string, string>> = {
  toolCorrectness: 'toolCorrectness', planEfficiency: 'planEfficiency', constraintAdherence: 'constraintAdherence', toolGrounding: 'toolGrounding',
};
const priorityColors: Readonly<Record<string, string>> = {
  P0: 'bg-error-subtle text-error', P1: 'bg-warning-subtle text-warning',
};

export function QualityProcessPanel({ metrics }: { metrics: readonly QualityMetric[] }) {
  const { t, localeTag } = useI18n();
  if (!metrics.length) return <p className="py-4 text-sm text-foreground-muted">{t(copy + 'noProcessDetails')}</p>;

  return <ul className="space-y-4">
    {metrics.map(metric => {
      const name = metricNames[metric.key];
      const label = name ? t(copy + 'processPanel.' + name) : metric.label;
      const { score } = metric;
      const color = score === null ? 'text-foreground-muted' : score >= 85 ? 'text-success' : score >= 70 ? 'text-warning' : 'text-error';
      return <li key={metric.key} className="space-y-1.5">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="text-xs font-bold">{label}</span>
          {metric.priority && <span className={'rounded px-1 py-0.5 text-[10px] font-semibold ' +
            (priorityColors[metric.priority] ?? 'bg-background-secondary text-foreground-secondary')}>{metric.priority}</span>}
          {metric.note && <span className="text-[11px] text-foreground-muted">{metric.note}</span>}
          <span className={'ml-auto text-sm font-semibold tabular-nums ' + color}>{score === null
            ? t(copy + 'processPanel.unmeasured') : formatMetric(score, undefined, localeTag)}</span>
        </div>
        <div className={'h-1.5 overflow-hidden rounded-full bg-background-secondary ' + color}
          role={score === null ? undefined : 'meter'} aria-label={score === null ? undefined : label}
          aria-valuemin={score === null ? undefined : 0} aria-valuemax={score === null ? undefined : 100} aria-valuenow={score ?? undefined}>
          {score !== null && <span className="block h-full rounded-full bg-current" style={{ width: score + '%' }} />}
        </div>
        {score === null && metric.naReason && <p className="text-[11px] text-foreground-muted">{metric.naReason}</p>}
      </li>;
    })}
  </ul>;
}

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

import { AlertTriangle, ArrowDown, Coins, GitBranch, Sparkles } from 'lucide-react';
import { StatusBadge } from '@/components/shared/feedback/StatusBadge';
import type { QualityReport } from '@/lib/api/modules/evaluation/evaluation-insights';
import { useI18n } from '@/i18n/provider';
import { formatMetric } from '../../shared/feedback/InsightReadState';

const copy = 'evaluation.qualityInsights.';
const cards = [
  { key: 'process', icon: GitBranch, label: 'process', anchor: 'process' },
  { key: 'cost', icon: Coins, label: 'cost', anchor: 'cost' },
  { key: 'error', icon: AlertTriangle, label: 'errors', anchor: 'problems' },
] as const;

export function QualityDimensionCards({ dimensions, openSection }: {
  dimensions: QualityReport['dimensions'];
  openSection(id: typeof cards[number]['anchor']): void;
}) {
  const { t, localeTag } = useI18n();

  return <section id="analysis" className="scroll-mt-16 rounded-xl border border-border bg-card shadow-sm">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-bold">
        <span className="grid size-6 place-items-center rounded-md bg-primary-subtle text-primary"><Sparkles size={14} aria-hidden /></span>
        {t(copy + 'dimensions.title')}
      </h2>
      <span className="text-[11px] text-foreground-muted">{t(copy + 'dimensions.hint')}</span>
    </div>
    <div className="space-y-3 p-4">
      <p className="text-[11px] text-foreground-muted">{t(copy + 'dimensions.baseline')}</p>
      <div className="grid gap-3 md:grid-cols-3">
        {cards.map(({ key, icon: Icon, label, anchor }) => {
          const dimension = dimensions[key];
          const covered = dimension.coverage > 0;
          const status = !covered ? 'pending' : dimension.status === '达标' ? 'success' : dimension.status === '关注' ? 'warning' : 'error';
          const color = status === 'success' ? 'text-success' : status === 'warning' ? 'text-warning' :
            status === 'error' ? 'text-error' : 'text-foreground-muted';
          return <button key={key} type="button" onClick={() => openSection(anchor)}
            className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-3 text-left hover:border-primary-border hover:bg-background-secondary">
            <div className="flex w-full flex-wrap items-center gap-1.5">
              <span className={'grid size-6 shrink-0 place-items-center rounded-md bg-background-secondary ' + color}><Icon size={14} aria-hidden /></span>
              <strong className="text-xs">{t(copy + label)}</strong>
              <span className="ml-auto text-[10px] font-semibold text-foreground-muted">{t(copy + 'dimensions.' + key + 'Question')}</span>
            </div>
            <div className="flex flex-wrap items-baseline gap-1.5">
              <span className={'text-2xl font-extrabold tabular-nums ' + color}>{covered ? formatMetric(dimension.score, undefined, localeTag) : 'N/A'}</span>
              {covered && <StatusBadge status={status} label={t(copy + (status === 'success' ? 'statusMeetsTarget' : status === 'warning' ?
                'statusNeedsAttention' : 'statusAbnormal'))} />}
              {dimension.coverage < 1 && <span className="text-[10px] text-foreground-muted">
                {t(copy + 'dimensions.coverage', { percentage: formatMetric(dimension.coverage * 100, '%', localeTag) })}
              </span>}
            </div>
            {dimension.signal && <p className="break-words text-[11px] text-foreground-secondary">
              {key === 'cost' && dimension.signal === '缺少成本达标阈值' ? t(copy + 'costThresholdMissing') : dimension.signal}
            </p>}
            <div className="mt-auto flex items-center gap-1.5 text-[11px] font-semibold text-primary">
              {t(copy + 'dimensions.' + key + 'Link')}<ArrowDown size={13} aria-hidden />
            </div>
          </button>;
        })}
      </div>
    </div>
  </section>;
}

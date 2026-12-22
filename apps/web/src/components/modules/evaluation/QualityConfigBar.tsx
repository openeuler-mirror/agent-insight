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

import { ChevronDown } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import type { InsightOptions, QualityWindow } from '@/lib/api/modules/evaluation/evaluation-insights';

const copy = 'evaluation.qualityInsights.config.';
const windows = ['1d', '1w', '1m'] as const;
const selectClass = 'w-full cursor-pointer appearance-none rounded-md border border-border bg-background pl-2.5 pr-7 py-1.5 text-xs';

export function QualityConfigBar({ options, agent, window, skill, onAgentChange, onWindowChange, onSkillChange }: {
  options: InsightOptions;
  agent: string;
  window: QualityWindow;
  skill: string;
  onAgentChange(agent: string): void;
  onWindowChange(window: QualityWindow): void;
  onSkillChange(skill: string): void;
}) {
  const { t, localeTag } = useI18n();

  return <section className="mb-3.5 flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
    <label className="flex min-w-0 items-center gap-2.5 text-[11px] font-semibold text-foreground-muted">
      <span className="shrink-0">{t(copy + 'agent')}</span>
      <span className="relative min-w-0">
        <select value={agent} disabled={!options.agents.length} onChange={event => onAgentChange(event.target.value)}
          className={selectClass + ' min-w-32 max-w-56 font-semibold text-foreground disabled:opacity-60'}>
          {!agent && <option value="">{t(copy + 'selectAgent')}</option>}
          {options.agents.map(item => <option key={item.name} value={item.name}>
            {item.name}{item.traceCount !== undefined ? ' (' + item.traceCount.toLocaleString(localeTag) + ')' : ''}
          </option>)}
        </select>
        <ChevronDown size={11} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" aria-hidden />
      </span>
    </label>
    <div className="flex min-w-0 flex-wrap items-center gap-2.5" role="group" aria-label={t(copy + 'timeRange')}>
      <span className="text-[11px] font-semibold text-foreground-muted">{t(copy + 'timeRange')}</span>
      <div className="flex rounded-lg bg-background-secondary p-0.5">
        {windows.map(option => <button key={option} type="button" aria-pressed={window === option} onClick={() => onWindowChange(option)}
          className={'whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold ' +
            (window === option ? 'bg-background text-primary shadow-sm' : 'text-foreground-secondary hover:text-foreground')}>
          {t(copy + option)}
        </button>)}
      </div>
    </div>
    <label className="flex min-w-0 items-center gap-1.5 text-[11px] text-foreground-muted">
      <span className="shrink-0">Skill</span>
      <span className="relative min-w-0">
        <select value={skill} onChange={event => onSkillChange(event.target.value)}
          className={selectClass + ' max-w-48 ' + (skill ? 'bg-primary-subtle font-semibold text-primary' : 'text-foreground-secondary')}>
          <option value="">{t(copy + 'all')}</option>
          {options.skills.map(item => <option key={item} value={item}>{item}</option>)}
        </select>
        <ChevronDown size={10} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2" aria-hidden />
      </span>
    </label>
  </section>;
}

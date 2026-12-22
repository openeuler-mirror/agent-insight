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

import { useEffect, useState, type ReactNode } from 'react';
import { StatusBadge, type StatusKind } from '@/components/shared/feedback/StatusBadge';
import { useI18n } from '@/i18n/provider';
import type { DebugResult } from '@/lib/api/modules/diagnosis/execution-diagnosis';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { formatDurationMs } from '@/lib/shared/trace-duration';
import { DiagnosisProgressFeed } from './DiagnosisProgressFeed';

type OverviewState = 'unknown' | 'failed' | 'pending' | 'running' | 'skipped' | 'done' | 'submitting' | 'waiting';

const badgeStyles: Record<OverviewState, StatusKind> = {
  unknown: 'warning', failed: 'error', pending: 'running', running: 'running', skipped: 'warning',
  done: 'success', submitting: 'running', waiting: 'pending',
};

export function DiagnosisTaskSummary({ result, readError, submitting, lastSyncedAt, latestStage, action }: {
  result?: DebugResult;
  readError?: unknown;
  submitting?: boolean;
  lastSyncedAt?: number;
  latestStage?: { summary: string; at?: string };
  action?: ReactNode;
}) {
  const { localeTag, t } = useI18n();
  const [now, setNow] = useState<number>();
  const report = result?.report;
  const row = result?.row;
  const running = row?.status === 'running' || row?.status === 'pending';
  const state: OverviewState = readError !== undefined ? 'unknown'
    : submitting && !running ? 'submitting'
      : report?.skippedReason ? 'skipped' : row?.status ?? 'waiting';
  const events = result?.progress?.events ?? [];
  const latest = events.at(-1);
  const activity = events.filter(event => !event.module);
  const startedAt = Date.parse(events[0]?.at ?? row?.ranAt ?? '');
  const lastProgressAt = latest?.at ?? latestStage?.at;
  const quietSince = lastProgressAt ? Date.parse(lastProgressAt) : startedAt;
  const elapsed = state === 'running' || state === 'pending' ? (now ?? lastSyncedAt ?? startedAt) - startedAt : NaN;

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  return <section className="rounded-lg border border-card-border bg-card p-4 shadow-sm" aria-label={t('diagnosis.progress.overview')}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-foreground">TraceDiagnosis</h3>
        <StatusBadge status={badgeStyles[state]} label={t('diagnosis.progress.state.' + state)} />
      </div>
      <div className="text-xs tabular-nums text-foreground-muted">
        {Number.isFinite(elapsed) && t('diagnosis.progress.elapsed', { duration: formatDurationMs(Math.max(elapsed, 0), localeTag) })}
        {state === 'done' && report && t('diagnosis.progress.duration', { duration: formatDurationMs(report.stats.durationMs, localeTag) })}
      </div>
    </div>
    <p className="mt-3 text-xs leading-6 text-foreground-secondary" aria-live="polite">
      {(state === 'running' || state === 'pending') && (latest?.summary ?? latestStage?.summary) || state === 'skipped' && report?.skippedReason ||
        t('diagnosis.progress.description.' + state)}
    </p>
    {state === 'running' && now !== undefined && now - quietSince >= 60_000 &&
      <p className="mt-2 text-xs leading-6 text-foreground-muted">{t('diagnosis.progress.quiet')}</p>}
    {lastProgressAt && <p className="mt-2 text-xs text-foreground-muted">
      {t('diagnosis.progress.lastProgress')} <time dateTime={lastProgressAt}>{new Date(lastProgressAt).toLocaleTimeString(localeTag)}</time>
    </p>}
    {!!activity.length && <details className="mt-3 border-t border-border pt-3">
      <summary className="cursor-pointer text-xs text-foreground-secondary">{t('diagnosis.execution-diagnosis-panel.diagnosis-progress')} · {activity.at(-1)?.title}</summary>
      <div className="mt-3"><DiagnosisProgressFeed events={activity} /></div>
    </details>}
    {lastSyncedAt !== undefined && <p className="mt-2 text-xs text-foreground-muted">
      {t('diagnosis.progress.lastRead')} <time dateTime={new Date(lastSyncedAt).toISOString()} className="tabular-nums">
        {new Date(lastSyncedAt).toLocaleTimeString(localeTag)}
      </time>
    </p>}
    {readError !== undefined ? <p role="alert" className="mt-3 break-words text-xs text-error">{errorMessage(readError)}</p>
      : row?.error && <p role="alert" className="mt-3 break-words text-xs text-error">{errorMessage(new ApiRequestError(500, row.error))}</p>}
    {action && <div className="mt-3">{action}</div>}
  </section>;
}

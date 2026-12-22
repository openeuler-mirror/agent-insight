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

import { Ban, CheckCheck, CheckCircle2, CircleHelp, Clock, FileCheck2, Loader2, MessageSquare, XCircle } from 'lucide-react';
import { STATUS_CLASSES, type StatusKind } from '@/components/shared/feedback/StatusBadge';
import { useI18n } from '@/i18n/provider';
import type { ModuleActivity } from './debug-report-evidence';

const states = {
  checking: { icon: Loader2, palette: 'running' },
  waiting: { icon: Loader2, palette: 'warning' },
  awaiting_analysis: { icon: Loader2, palette: 'warning' },
  evidence: { icon: FileCheck2, palette: 'running' },
  updates: { icon: MessageSquare, palette: 'running' },
  stage_done: { icon: CheckCheck, palette: 'success' },
  skipped: { icon: Ban, palette: 'cancelled' },
  failed: { icon: XCircle, palette: 'error' },
  interrupted: { icon: XCircle, palette: 'error' },
  unknown: { icon: CircleHelp, palette: 'error' },
  result: { icon: CheckCircle2, palette: 'success' },
  missing: { icon: Clock, palette: 'pending' },
} as const satisfies Record<ModuleActivity, { icon: typeof Clock; palette: StatusKind }>;

export function DiagnosisModuleStatus({ activity, arrivalSeq }: { activity: ModuleActivity; arrivalSeq?: number }) {
  const { t } = useI18n();
  const { icon: Icon, palette } = states[activity];
  const motion = activity === 'checking' ? ' motion-safe:animate-spin' :
    activity === 'waiting' || activity === 'awaiting_analysis' ? ' motion-safe:animate-[spin_2.5s_linear_infinite]' : '';
  const stopped = ['failed', 'interrupted', 'unknown', 'result', 'missing', 'skipped'].includes(activity);
  const arrival = Boolean(arrivalSeq) && !stopped;
  return <span key={arrivalSeq ?? 0} role="status" data-module-activity={activity}
    className={'inline-flex min-h-5 items-center gap-1 rounded-sm border px-1.5 text-xs font-medium ' + STATUS_CLASSES[palette].subtle +
      (arrival ? ' diagnosis-status-arrival' : '')}>
    <span className={'inline-flex shrink-0' + (arrival ? ' diagnosis-status-pop' : '')}>
      <Icon aria-hidden className={'size-3.5' + motion} />
    </span>
    <span>{t('diagnosis.progress.moduleStatus.' + activity)}</span>
  </span>;
}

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

import { useState, type ReactNode } from 'react';
import { ExpandableText } from '@/components/shared/ui/ExpandableText';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { DebugProgressEvent, DebugProgressRef, DebugStatus } from '@/lib/api/modules/diagnosis/execution-diagnosis';

export const diagnosisStatusKeys = {
  pending: 'diagnosis.execution-diagnosis-panel.accepted',
  running: 'diagnosis.execution-diagnosis-panel.running',
  done: 'diagnosis.execution-diagnosis-panel.completed',
  failed: 'diagnosis.execution-diagnosis-panel.failed',
  skipped: 'diagnosis.execution-diagnosis-panel.skipped',
} as const satisfies Record<DebugStatus, string>;

const eventSources: Record<string, string> = {
  task: 'diagnosis.progress.taskEvent',
  tool: 'diagnosis.progress.toolEvent',
  evidence: 'diagnosis.progress.evidenceEvent',
  analysis: 'diagnosis.progress.analysisEvent',
  stage: 'diagnosis.progress.stageEvent',
};

const eventStates: Record<string, string> = {
  ...diagnosisStatusKeys,
  started: 'diagnosis.progress.eventStarted',
  completed: 'diagnosis.progress.eventReceived',
  update: 'diagnosis.progress.eventReceived',
};

export function DiagnosisProgressFeed({ events, renderRef }: {
  events: readonly DebugProgressEvent[];
  renderRef?: (ref: DebugProgressRef) => ReactNode;
}) {
  const { localeTag, t } = useI18n();
  const [showAll, setShowAll] = useState(false);
  if (!events.length) return null;
  const visible = showAll ? events : events.slice(-4);

  return <div className="space-y-3">
    {events.length > 4 && <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => setShowAll(value => !value)}>
      {showAll ? t('diagnosis.progress.hideEarlier') : t('diagnosis.progress.showEarlier', { count: events.length - 4 })}
    </Button>}
    <ol className="space-y-4">
      {visible.map(event => {
        const status = Object.hasOwn(eventStates, event.state) ? t(eventStates[event.state]) : event.state;
        const source = event.kind && Object.hasOwn(eventSources, event.kind)
          ? t(eventSources[event.kind]) : event.module ?? t('diagnosis.progress.taskEvent');
        return <li key={event.seq} className="relative border-l border-border pl-4">
          <span className={`absolute -left-1 top-1.5 size-2 rounded-full ${event.state === 'failed' ? 'bg-error' : 'bg-foreground-muted'}`} />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-foreground-muted">
            <time dateTime={event.at} className="tabular-nums">{new Date(event.at).toLocaleTimeString(localeTag)}</time>
            <span>{source}</span>
            {status && <span>{status}</span>}
          </div>
          {event.title && <p className="mt-1 break-words text-xs font-medium text-foreground">{event.title}</p>}
          {event.summary && <ExpandableText maxLines={4} className="mt-1 whitespace-pre-line break-words text-xs leading-6 text-foreground-secondary"
            expandLabel={t('diagnosis.progress.expandText')} collapseLabel={t('diagnosis.progress.collapseText')}>
            {event.summary}
          </ExpandableText>}
          {!!event.refs?.length && <ul className="mt-1 flex flex-wrap gap-3 text-xs">
            {event.refs.map(ref => <li key={ref.spanId}>
              {renderRef?.(ref) ?? <span className="text-foreground-muted">Trace #{ref.traceStepIndex}</span>}
            </li>)}
          </ul>}
        </li>;
      })}
    </ol>
  </div>;
}

'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useI18n } from '@/i18n/provider';
import { createObservationClient } from '@/lib/api/observation';
import type { SkillExecution } from '@/lib/api/skill-workflows';
import { indexTraceSpans, spanText } from '@/lib/observation/trace-detail';
import { formatDurationMs } from '@/lib/trace-duration';
import { copyTraceText } from '@/lib/trace-copy';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { TraceTimeline } from '@/components/observation/TraceTimeline';
import { SmartViewerConfigProvider } from '@/components/observation/SmartViewer';

const api = createObservationClient();

export function SkillExecutionDrawer({ projectId, skill, execution, onClose }: {
  projectId: string; skill: string; execution: SkillExecution; onClose: () => void;
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [copyState, setCopyState] = useState<'copied' | 'failed'>();
  const traceId = execution.traceId;
  const traceHref = traceId && '/trace/' + encodeURIComponent(traceId);
  const read = useCallback((signal: AbortSignal) => api.detail(projectId, traceId!, signal), [projectId, traceId]);
  const result = useInsightRead(read, !!traceId);
  const trace = result?.data;
  const index = useMemo(() => trace && indexTraceSpans(trace.spans, trace.rootSpanId), [trace]);
  const fields = index?.byId.get(index.rootId ?? '')?.span.attributes;
  const framework = fields && spanText(fields['agent_insight.framework'], fields['agent.framework'], fields.framework);
  const model = fields && spanText(fields['gen_ai.request.model'], fields.model);
  const taskId = fields && spanText(fields['task.id'], fields.taskId);
  const duration = formatDurationMs(execution.latencyMs, localeTag);

  useEffect(() => { dialog.current?.showModal(); }, []);
  async function copyQuery() {
    if (!execution.input) return;
    try { await copyTraceText(execution.input); setCopyState('copied'); }
    catch { setCopyState('failed'); }
  }

  return <dialog ref={dialog} aria-label={t('optimization.parity.analyzeExecution')} onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}
    style={{ background: 'var(--background)', borderLeft: '1px solid var(--border)', boxShadow: '-12px 0 32px -8px var(--shadow-color-lg)' }}
    className="fixed inset-y-0 right-0 left-auto ml-auto h-dvh max-h-none w-full max-w-none overflow-hidden text-foreground sm:w-[min(60%,960px)] sm:min-w-[480px] backdrop:bg-black/30">
    <div className="flex h-full flex-col">
      <header style={{ padding: '14px 20px 12px', borderBottom: '1px solid var(--border)', background: 'var(--card-bg)', flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 10.5, color: 'var(--foreground-muted)', display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 4, alignItems: 'center' }}>
              <span className="break-all font-mono">{execution.executionId}</span>
              <time dateTime={execution.timestamp}>· {new Date(execution.timestamp).toLocaleString(localeTag)}</time>
            </div>
            <div className="flex items-start gap-1.5">
              <div className="line-clamp-2 min-w-0" style={{ fontSize: 13.5, fontWeight: 500 }} title={execution.input}>
                {execution.input || '(' + t('optimization.parity.noQuery') + ')'}
              </div>
              {execution.input && <button type="button" onClick={() => void copyQuery()} title={t('traceTree.copy')} aria-label={t('traceTree.copy')}
                className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-sm border border-border text-[11px] text-foreground-muted">
                {copyState === 'copied' ? '✓' : '⧉'}
              </button>}
            </div>
            {copyState === 'failed' && <p role="alert" className="mt-1 text-xs text-error">{t('common.copyFailed')} · WEB_TRACE_COPY_FAILED</p>}
          </div>
          <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
            {taskId && <Link href={'/skill-eval?' + new URLSearchParams({ skill, taskId })} className="ai-btn-s text-[11px]">{t('nav.skillEval')} ↗</Link>}
            {traceHref && <Link href={traceHref} className="ai-btn-s text-[11px]">{t('skills.skillLibrary.viewTrace')} ↗</Link>}
            <button type="button" aria-label={t('common.close')} title={t('common.close')} onClick={() => dialog.current?.close()}
              className="inline-flex size-7 items-center justify-center rounded-md border border-border text-foreground-secondary">✕</button>
          </div>
        </div>
        <dl style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 11, color: 'var(--foreground-secondary)' }}>
          {execution.platform && <DrawerMetric label={t('dashboard.table.framework')} value={execution.platform} />}
          {model && <DrawerMetric label={t('tracePage.columnModel')} value={model} />}
          {execution.latencyMs !== undefined && <DrawerMetric label={t('metrics.latency')} value={duration} />}
          {execution.answerScore !== undefined && <DrawerMetric label={t('optimization.skillHistory.score')} value={Math.round(execution.answerScore * 100) + '%'} />}
        </dl>
      </header>
      <div style={{ flex: 1, overflow: 'auto', padding: '14px 20px' }}>
        {traceId && <InsightReadState state={result} loading={t('optimization.skillHistory.loadingSkillExecutionHistory')} />}
        {index?.items.length && traceHref ? <SmartViewerConfigProvider jsonCollapsed={framework === 'langfuse-langgraph' ? false : 2}>
          <TraceTimeline index={index} fullIndex={index} projectId={projectId} spanHref={spanId => traceHref + '?' + new URLSearchParams({ spanId })} />
        </SmartViewerConfigProvider> : (!traceId || trace) && <p className="py-10 text-center text-xs text-foreground-muted">{t('observation.trace-timeline.no-matching-steps')}</p>}
      </div>
    </div>
  </dialog>;
}

function DrawerMetric({ label, value }: { label: string; value: string }) {
  return <div className="flex items-center gap-1"><dt className="text-foreground-muted">{label}</dt><dd>{value}</dd></div>;
}

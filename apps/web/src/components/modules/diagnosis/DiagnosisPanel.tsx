'use client';
import Link from 'next/link';
import { TraceSkillsVerification } from './SkillsVerification';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { createAnalysisMatchApi, type AnalysisMatch, type AnalysisMode } from '@/lib/api/modules/diagnosis/analysis-match';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
type Scope = { projectId: string; executionId: string; traceId?: string; reportReturnTo?: string; locateSpan?: (spanId: string) => boolean };
const matching = createAnalysisMatchApi();
function Feedback({ error }: { error: unknown }) { return error === undefined ? null : <p role="alert" className="break-words text-sm text-error">{errorMessage(error)}</p>; }
export function AnalysisMatchPanel({ projectId, executionId, refreshAfter, onAligned }: Scope & {
  refreshAfter?: { executionId: string };
  onAligned?: () => void;
}) {
  const { t: translate } = useI18n();
  const [data, setData] = useState<AnalysisMatch>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(true);
  const request = useRef<AbortController | null>(null);
  const manual = useRef(false);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    manual.current = false;
  }, [projectId, executionId]);
  useEffect(() => {
    if (manual.current) return;
    const controller = request.current = new AbortController();
    setBusy(true);
    setError(undefined);
    matching.read(projectId, executionId, controller.signal).then(
      value => { if (!controller.signal.aborted) setData(value); },
      failure => { if (!controller.signal.aborted) setError(failure); },
    ).finally(() => {
      if (!controller.signal.aborted && request.current === controller) { request.current = null; setBusy(false); }
    });
    return () => controller.abort();
  }, [projectId, executionId, refreshAfter]);
  async function run(mode: AnalysisMode) {
    if (request.current) return;
    const active = request.current = new AbortController();
    manual.current = true;
    setError(undefined); setBusy(true);
    try {
      const result = await matching.run(projectId, executionId, mode, active.signal);
      if (!active.signal.aborted) {
        setData(result);
        if (result.analyzed && result.mode === 'compare') onAligned?.();
      }
    } catch (failure) {
      if (!active.signal.aborted) setError(failure);
    } finally {
      if (request.current === active) {
        request.current = null;
        manual.current = false;
        if (!active.signal.aborted) setBusy(false);
      }
    }
  }
  return <section className="space-y-3 rounded-md border border-border p-3 text-sm">
    <h3 className="font-semibold">{translate('diagnosis.execution-diagnosis-panel.process-alignment-analysis')}</h3>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy} onClick={() => void run('compare')}>{translate('diagnosis.execution-diagnosis-panel.compare-against-the-main-skill-workflow')}</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('dynamic')}>{translate('diagnosis.execution-diagnosis-panel.analyze-dynamic-trajectory')}</Button>
    </div>
    {busy && <p role="status">{translate('diagnosis.execution-diagnosis-panel.reading-or-analyzing-execution-process')}</p>}
    <Feedback error={error} />
    {data?.analyzed && <>
      <p>{data.mode === 'compare' ? translate('diagnosis.execution-diagnosis-panel.process-alignment') : translate('diagnosis.execution-diagnosis-panel.dynamic-trajectory')} · {data.interactionCount}{" "}{translate('diagnosis.execution-diagnosis-panel.interactions')}
        {data.usedSkillName && ` · ${data.usedSkillName} v${data.usedSkillVersion ?? '—'}`}
        {data.hasUpdate && translate('diagnosis.execution-diagnosis-panel.execution-record-updated')}</p>
      {data.match?.method === 'exact-normalized-step-label' &&
        <p className="text-xs text-foreground-muted">{translate('diagnosis.execution-diagnosis-panel.alignmentLabelOnly')}</p>}
      {data.match?.method === 'semantic-workflow-alignment' && data.attribution?.truncated === true &&
        <p className="text-xs text-foreground-muted">{translate('diagnosis.execution-diagnosis-panel.alignmentPartialEvidence')}</p>}
      {data.attribution?.state === 'unavailable' &&
        <p role="status" className="text-xs text-warning">{translate('diagnosis.execution-diagnosis-panel.alignmentAttributionUnavailable')}</p>}
      {data.analysisText && <p className="whitespace-pre-wrap break-words">{data.analysisText}</p>}
      {([[translate('diagnosis.execution-diagnosis-panel.expected-workflow'), data.staticMermaid], [translate('diagnosis.execution-diagnosis-panel.actual-trajectory'), data.dynamicMermaid], [translate('diagnosis.execution-diagnosis-panel.extracted-steps'), data.extractedSteps],
        [translate('diagnosis.execution-diagnosis-panel.process-structure'), data.flowJson], [translate('diagnosis.execution-diagnosis-panel.alignment-results'), data.match], [translate('diagnosis.execution-diagnosis-panel.attribution-evidence'), data.attribution]] as const).map(([label, content]) => content
          ? <details key={label}><summary className="cursor-pointer">{label}</summary>
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border p-2 text-xs">
              {typeof content === 'string' ? content : JSON.stringify(content, null, 2)}</pre></details> : null)}
    </>}
    {data?.analyzed === false && !busy && <p className="text-foreground-muted">{translate('diagnosis.execution-diagnosis-panel.this-execution-has-not-been-analyzed-yet')}</p>}
  </section>;
}

export function DiagnosisPanel({ projectId, executionId }: {
  projectId: string; executionId: string; traceId?: string; reportReturnTo?: string; locateSpan?: (spanId: string) => boolean;
}) {
  const { t } = useI18n();
  return <section className="space-y-3 rounded-md border border-border p-4 text-sm">
    <h3 className="font-semibold">{t('diagnosis.workspace.title')}</h3>
    <p className="text-foreground-muted">{t('diagnosis.workspace.snapshotHint')}</p>
    <Button asChild size="sm"><Link href={'/diagnosis?' + new URLSearchParams({ executionId })}>{t('diagnosis.workspace.openWorkspace')}</Link></Button>
    <TraceSkillsVerification projectId={projectId} executionId={executionId}/>
  </section>;
}

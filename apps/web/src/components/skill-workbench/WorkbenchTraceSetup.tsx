'use client';

import { useI18n } from '@/i18n/provider';
import { useCallback, useState } from 'react';
import { SpanPicker } from '@/components/evaluation/ExperimentForm';
import { InsightReadState, useInsightRead } from '@/components/evaluation/InsightReadState';
import { useEvaluationMutation } from '@/components/evaluation/useEvaluationMutation';
import { Button } from '@/components/ui/button';
import type { ExperimentEvidence } from '@/lib/api/evaluation';
import { createObservationClient, type TraceSummary } from '@/lib/api/observation';
import type { WorkbenchTraceInput } from '@/lib/api/workbench-evaluation';

const observation = createObservationClient();

type DatasetCase = Parameters<typeof SpanPicker>[0]['item'];

export function WorkbenchTraceSetup({ projectId, cases, ab, selectedEvidence, selectedTraces, onEvidence, onTraces }: {
  projectId: string;
  cases?: DatasetCase[];
  ab: boolean;
  selectedEvidence: ReadonlyMap<string, ExperimentEvidence>;
  selectedTraces: WorkbenchTraceInput[];
  onEvidence: (caseId: string, evidence?: ExperimentEvidence) => void;
  onTraces: (traces: WorkbenchTraceInput[]) => void;
}) {
  const { t } = useI18n();
  const read = useCallback((signal: AbortSignal) => observation.list(projectId, signal), [projectId]);
  const result = useInsightRead(read);
  const [extra, setExtra] = useState<{ items: TraceSummary[]; nextCursor?: string }>();
  const load = useEvaluationMutation();
  const cursor = extra ? extra.nextCursor : result?.data?.nextCursor;
  const traces = result?.data ? [...result.data.items, ...(extra?.items ?? [])] : undefined;
  const traceCases: DatasetCase[] = selectedTraces.map(trace => ({
    id: trace.traceId, input: traces?.find(item => item.traceId === trace.traceId)?.name ?? trace.traceId, expectedOutput: '', evaluationFocus: '', tags: [], trajectory: '', values: {},
  }));
  const evidenceCases = cases ?? traceCases;
  return <section className="space-y-2">
    <h4 className="text-sm font-medium">{ab ? t('skillWorkbench.workbenchTraceSetup.chooseTraceInputAndRerunBothAB') : t('skillWorkbench.workbenchTraceSetup.chooseExistingOutputToScore')}</h4>
    <InsightReadState state={result} loading={t('skillWorkbench.workbenchTraceSetup.loadingTraces')} />
    {traces && !cases && <ul className="max-h-56 space-y-1 overflow-auto rounded-md border border-border p-3">
      {traces.map(trace => <li key={trace.traceId}>
        <label className="flex gap-2 break-words text-sm">
          <input type="checkbox" checked={selectedTraces.some(item => item.traceId === trace.traceId)} onChange={event => {
            const checked = event.target.checked;
            const next = checked ? [...selectedTraces, trace] : selectedTraces.filter(item => item.traceId !== trace.traceId);
            if (!checked) onEvidence(trace.traceId);
            onTraces(next.map(item => ({ traceId: item.traceId, revision: item.revision })));
          }} />
          {trace.name} · {trace.traceId}
        </label>
      </li>)}
    </ul>}
    {traces && !ab && <ul className="max-h-96 space-y-2 overflow-auto">
      {evidenceCases.map(item => <SpanPicker key={item.id} item={item} projectId={projectId}
        traces={cases ? traces : traces.filter(trace => trace.traceId === item.id)} initial={selectedEvidence.get(item.id)}
        onChange={value => onEvidence(item.id, value)} />)}
    </ul>}
    {!ab && <ul className="space-y-1 break-words text-xs text-foreground-muted">
      {evidenceCases.flatMap(item => {
        const current = selectedEvidence.get(item.id);
        return current ? [<li key={item.id}>{item.input || item.id} · {current.traceId} / {current.spanId}</li>] : [];
      })}
    </ul>}
    {cursor && <Button size="sm" type="button" variant="outline" disabled={load.busy} onClick={() => void load.run(cursor,
      async signal => {
        const page = await observation.list(projectId, signal, cursor);
        if (signal.aborted) return;
        setExtra(previous => ({ items: [...(previous?.items ?? []), ...page.items], nextCursor: page.nextCursor }));
      })}>{t('skillWorkbench.workbenchTraceSetup.loadMoreTraces')}</Button>}
    {load.error && <p role="alert" className="text-sm text-error">{load.error}</p>}
  </section>;
}

'use client';

import { useEffect, useRef, useState } from 'react';
import { SpanPicker } from '@/components/modules/evaluation/ExperimentForm';
import { ExperimentTraceSelection } from '@/components/modules/evaluation/ExperimentTraceSelection';
import type { ExperimentEvidence } from '@/lib/api/modules/evaluation/evaluation';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import type { WorkbenchTraceInput } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { errorMessage } from '@/lib/shared/errors/api-request';
import type { ExperimentTraceAgent } from '@/lib/modules/evaluation/experiment-agent-choices';
import { experimentSpanOutput } from '@/lib/modules/evaluation/experiment-reference-import';
import type { ExperimentTraceFilters } from '@/lib/modules/evaluation/experiment-trace-source';

const observation = createObservationClient();

type DatasetCase = Parameters<typeof SpanPicker>[0]['item'];

export function WorkbenchTraceSetup({ projectId, agent, cases, ab, watch, selectedEvidence, selectedTraces, onEvidence, onTraces }: {
  projectId: string;
  agent: ExperimentTraceAgent;
  cases?: readonly DatasetCase[];
  ab: boolean;
  watch: boolean;
  selectedEvidence: ReadonlyMap<string, ExperimentEvidence>;
  selectedTraces: WorkbenchTraceInput[];
  onEvidence: (caseId: string, evidence?: ExperimentEvidence) => void;
  onTraces: (update: (previous: WorkbenchTraceInput[]) => WorkbenchTraceInput[]) => void;
}) {
  const [filters, setFilters] = useState<ExperimentTraceFilters>();
  const [inputs, setInputs] = useState<ReadonlyMap<string, { input?: string; taskId?: string }>>(new Map());
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  const requests = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const active = requests.current;
    return () => active.forEach(request => request.abort());
  }, []);

  async function select(traceId: string, input?: string, batchSignal?: AbortSignal, taskId?: string): Promise<boolean> {
    if (selectedTraces.some(trace => trace.traceId === traceId)) {
      onTraces(previous => previous.filter(trace => trace.traceId !== traceId));
      onEvidence(traceId);
      return true;
    }
    if (requests.current.has(traceId)) return false;
    const request = new AbortController();
    const signal = batchSignal ? AbortSignal.any([request.signal, batchSignal]) : request.signal;
    requests.current.set(traceId, request);
    setBusy(requests.current.size);
    setError('');
    try {
      const detail = await observation.detail(projectId, traceId, signal);
      if (signal.aborted || detail.indexing) return false;
      const root = detail.spans.find(span => span.spanId === detail.rootSpanId);
      const output = root && experimentSpanOutput(root) != null ? root : detail.spans.findLast(
        span => span.attributes.role === 'assistant' && experimentSpanOutput(span) != null);
      if (!ab && !output) return false;
      onTraces(previous => previous.some(trace => trace.traceId === traceId) ? previous : [...previous, { traceId, revision: detail.revision }]);
      setInputs(previous => new Map(previous).set(traceId, { input: input || String(root?.attributes.input ?? ''), taskId }));
      if (!ab && output) onEvidence(traceId, { caseId: traceId, traceId, revision: detail.revision, spanId: output.spanId });
      return true;
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure));
      return false;
    } finally {
      requests.current.delete(traceId);
      if (!request.signal.aborted) setBusy(requests.current.size);
    }
  }

  return <>
    <ExperimentTraceSelection projectId={projectId} agentName={agent.agentName} agentHarness={agent.agentHarness}
      traceAgentName={agent.traceAgentName} watch={watch} filters={filters} onFiltersChange={setFilters}
      selectedInputs={inputs} selectedIds={new Set(selectedTraces.map(trace => trace.traceId))}
      pending={requests.current} pendingCount={busy} onToggle={select}
      onClear={() => {
        requests.current.forEach(request => request.abort());
        requests.current.clear();
        setBusy(0);
        for (const trace of selectedTraces) onEvidence(trace.traceId);
        onTraces(() => []);
      }}
      renderBindings={cases && !ab ? choices => <ul className="space-y-2 px-3 pb-3">
        {cases.map(item => <SpanPicker key={item.id} item={item} projectId={projectId} traces={choices}
          initial={selectedEvidence.get(item.id)} onChange={value => onEvidence(item.id, value)} />)}
      </ul> : undefined} />
    {error && <p role="alert" className="text-xs text-error">{error}</p>}
  </>;
}

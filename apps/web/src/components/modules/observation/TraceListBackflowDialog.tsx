'use client';

import { useMemo } from 'react';
import { TraceDatasetBackflow } from '@/components/modules/evaluation/TraceDatasetBackflow';
import type { BackflowResult } from '@/lib/api/modules/evaluation/dataset-backflow';

export function TraceListBackflowDialog({ projectId, selection, onClose, onSaved }: {
  projectId: string; selection: readonly string[]; onClose(): void; onSaved(result: BackflowResult): void;
}) {
  const sources = useMemo(() => selection.map(id => {
    const [traceId, spanId] = id.split(':');
    return { traceId, ...(spanId && { spanId }) };
  }), [selection]);
  return <TraceDatasetBackflow projectId={projectId} sources={sources} onClose={onClose} onSaved={onSaved} />;
}

'use client';

import { useEffect, useMemo, useState } from 'react';
import { createEvaluationClient, type Experiment } from '@/lib/api/modules/evaluation/evaluation';
import { sourceGroups } from '@/lib/modules/optimization/experiment-optimization';
import { errorMessage } from '@/lib/shared/errors/api-request';

const api = createEvaluationClient();
type Group = { rounds: Experiment[]; missingSource?: boolean; error?: string };

export function useExperimentGroups(projectId: string, items?: Experiment[]) {
  const [open, setOpen] = useState<string[]>([]);
  const [groups, setGroups] = useState(new Map<string, Group>());
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    async function load(task: NonNullable<Experiment['optimization']>) {
      const { taskId } = task;
      let group: Group;
      try {
        const rows: Experiment[] = [];
        for (let offset = 0; ; offset += 100) {
          const response = await api.listExperiments(projectId, signal, { taskId, offset, limit: 100 });
          rows.push(...response.items.filter(row => row.optimization?.taskId === taskId));
          if (response.items.length < 100 || offset + 100 >= (response.total ?? Infinity)) break;
        }
        const sources = [...new Set(rows.map(row => row.optimization!.sourceExperimentId))];
        const baselines = await Promise.all(sources.map(id => api.getExperimentReport(projectId, id, signal)
          .then(result => result.experiment).catch(() => undefined)));
        group = sourceGroups(rows, baselines.filter((row): row is Experiment => !!row));
      } catch (failure) {
        group = { rounds: [], error: errorMessage(failure) };
      }
      if (!signal.aborted) setGroups(previous => new Map(previous).set(taskId, group));
    }
    for (const item of items ?? []) {
      if (item.optimization && open.includes(item.optimization.taskId)) void load(item.optimization);
    }
    return () => request.abort();
  }, [open, items, projectId]);
  const visible = useMemo(() => items?.flatMap(item => !item.optimization ? [item] :
    open.includes(item.optimization.taskId) ? groups.get(item.optimization.taskId)?.rounds ?? [] : []), [items, groups, open]);
  function toggle(id: string) {
    setOpen(current => current.includes(id) ? current.filter(task => task !== id) : [...current, id]);
  }
  return { open, groups, visible, toggle };
}

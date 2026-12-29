'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import { createEvaluationClient, type Experiment } from '@/lib/api/modules/evaluation/evaluation';
import { createComparisonReader } from '@/lib/api/modules/evaluation/experiment-comparison';
import { buildComparison, comparisonSelection, type ComparisonRun } from '@/lib/modules/evaluation/experiment-comparison';
import { errorMessage } from '@/lib/shared/errors/api-request';

const api = createEvaluationClient();
const key = 'evaluation.compare.';

export function comparisonHref(ids: readonly string[], compare = false) {
  const query = new URLSearchParams();
  for (const id of ids) query.append(compare ? 'compare' : 'select', id);
  return '/experiments' + (query.size ? '?' + query : '');
}

function finished(item: Experiment) {
  return !item.listSummary?.watchMode && !item.listSummary?.cancellationPending &&
    (item.state === 'completed' || item.listSummary?.partial);
}

type Entry = { data: ComparisonRun; error?: never } | { data?: never; error: string };

export function useExperimentComparison(projectId: string, page: Experiment[] | undefined, revision: number) {
  const { t } = useI18n();
  const router = useRouter();
  const search = useSearchParams();
  const show = search.has('compare');
  const fromQuery = search.toString();
  const [ids, setIds] = useState(() => comparisonSelection(search.getAll(show ? 'compare' : 'select')));
  const [entries, setEntries] = useState<Map<string, Entry>>(() => new Map());
  useEffect(() => {
    const params = new URLSearchParams(fromQuery);
    setIds(comparisonSelection(params.getAll(show ? 'compare' : 'select')));
  }, [fromQuery, show]);

  const cache = useRef(new Map<string, Entry>());
  useEffect(() => {
    cache.current = new Map();
    setEntries(cache.current);
  }, [projectId, revision]);
  const selected = useMemo(() => ids.flatMap(id => entries.get(id)?.data ?? []), [ids, entries]);
  const first = selected[0];
  const selection = ids.length > 0;
  useEffect(() => {
    if (!selection) {
      if (cache.current.size) {
        cache.current = new Map();
        setEntries(cache.current);
      }
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    const reader = createComparisonReader(projectId, signal);
    const visible = new Map(page?.map(row => [row.id, row]));
    const candidates = show || !first ? [] : (page ?? []).filter(item => finished(item) && (
      first.traceSignature || (item.plan.mode !== 'score_only' && item.plan.dataset.id === first.datasetId)
    )).map(item => item.id);
    const wanted = [...new Set([...ids, ...candidates])];
    async function consume() {
      while (wanted.length && !signal.aborted) {
        const id = wanted.shift()!;
        if (cache.current.has(id)) continue;
        let entry: Entry;
        try {
          const item = visible.get(id) ?? (await api.getExperimentReport(projectId, id, signal)).experiment;
          entry = finished(item) ? { data: await reader.load(item) } : { error: t(key + 'notReady') };
        } catch (failure) {
          if (signal.aborted) return;
          entry = { error: errorMessage(failure) };
        }
        if (!signal.aborted) {
          cache.current.set(id, entry);
          setEntries(new Map(cache.current));
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(3, wanted.length) }, consume));
    return () => controller.abort();
    // A page change fetches only new candidates. In-flight reads update entries without restarting the queue.
  }, [ids, page, projectId, revision, selection, show, first, t]);

  const loaded = selected.length === ids.length;
  const table = useMemo(() => buildComparison(selected), [selected]);
  const error = ids.map(id => entries.get(id)?.error).find(Boolean);
  const issues = useMemo(() => {
    const values = new Map<string, string>();
    for (const row of page ?? []) {
      if (ids.includes(row.id)) continue;
      const entry = entries.get(row.id);
      const mismatch = first && !first.traceSignature && (row.plan.mode === 'score_only' || row.plan.dataset.id !== first.datasetId);
      const reason = !finished(row) ? 'notReady' : !selection ? undefined : mismatch ? 'dataset' :
        entry?.error ? 'cannotRead' : !loaded || !entry?.data ? 'checking' : buildComparison([...selected, entry.data]).reason;
      if (reason) values.set(row.id, t(key + reason));
    }
    return values;
  }, [page, ids, entries, first, selected, selection, loaded, t]);

  function toggle(id: string) {
    setIds(previous => previous.includes(id) ? previous.filter(value => value !== id) :
      issues.has(id) ? previous : [...previous, id]);
  }
  function setBase(id: string) {
    const next = comparisonSelection(ids, id);
    setIds(next);
    if (show) router.replace(comparisonHref(next, true), { scroll: false });
  }
  const ready = loaded && ids.length >= 2 && !table.reason;
  const hint = !first ? '' : !first.datasetId ? t(key + 'sameTraces', { count: first.cases.length })
    : first.traceSignature ? t(key + 'sameSource') : t(key + 'sameAsset', { name: first.datasetName || first.datasetId });
  return { ids, entries, selected, show, ready, loaded, error, table, issues, hint, toggle, setBase,
    begin: () => ready && router.push(comparisonHref(ids, true)),
    adjust: () => router.push(comparisonHref(ids)), clear: () => { setIds([]); if (fromQuery) router.replace('/experiments'); } };
}

'use client';

import { useI18n } from '@/i18n/provider';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createBenchmarkClient } from '@/lib/api/modules/evaluation/benchmark';
import type { SkillBenchmarkResult } from '@/lib/api/modules/evaluation/benchmark';
import { errorMessage } from '@/lib/shared/errors/api-request';

const api = createBenchmarkClient();

export function SkillBenchmarkGeneration({ projectId, name, version }: { projectId: string; name: string; version: number }) {
  const { t } = useI18n();
  const [routing, setRouting] = useState(true);
  const [outcome, setOutcome] = useState(true);
  const [count, setCount] = useState(4);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<SkillBenchmarkResult>();
  const pending = useRef<AbortController>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  async function generate() {
    if (pending.current || (!routing && !outcome) || (routing && (!Number.isInteger(count) || count < 1 || count > 8))) return;
    const active = new AbortController();
    pending.current = active;
    setBusy(true);
    setError('');
    try {
      const value = await api.generateSkillData(projectId, name, {
        version, includeRouting: routing, includeOutcome: outcome, ...(routing && { routingCount: count }),
      }, active.signal);
      if (!active.signal.aborted) setResult(value);
    } catch (failure) {
      if (!active.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  return <details className="space-y-3 rounded-lg border border-border p-4 text-sm">
    <summary className="cursor-pointer font-medium">{t('skills.skillBenchmarkGeneration.benchmarkForVersion', { version })}</summary>
    <fieldset disabled={busy} className="mt-3 space-y-2">
      <label className="flex items-center gap-2"><input type="checkbox" checked={routing} onChange={event => setRouting(event.target.checked)} />{t('skills.skillBenchmarkGeneration.generateSkillRecallData')}</label>
      {routing && <label className="block space-y-1">{t('skills.skillBenchmarkGeneration.recallSamples18')}<Input className="max-w-32" type="number" min={1} max={8}
        value={count} onChange={event => setCount(Number(event.target.value))} /></label>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={outcome} onChange={event => setOutcome(event.target.checked)} />{t('skills.skillBenchmarkGeneration.generateSkillExecutionOutcomeData')}</label>
      <Button type="button" size="sm" disabled={(!routing && !outcome) || (routing && (!Number.isInteger(count) || count < 1 || count > 8))}
        onClick={() => void generate()}>{busy ? t('platform.clientInstall.generating') : t('skills.skillBenchmarkGeneration.generateBenchmark')}</Button>
    </fieldset>
    {error && <p role="alert" className="break-words text-error">{error}</p>}
    {result && <div className="space-y-2" role="status">
      <p>{t('skills.skillBenchmarkGeneration.recallSummary', { added: result.created.routing.length, total: result.inventory.routingCount })}</p>
      <p>{t('skills.skillBenchmarkGeneration.outcomeSummary', { added: result.created.outcome.length, total: result.inventory.outcomeCount })}</p>
      {result.skipped.routingDuplicates.length > 0 && <p>{t('skills.skillBenchmarkGeneration.skippedRecallSummary', { count: result.skipped.routingDuplicates.length })}</p>}
      {result.skipped.outcomeAlreadyExists && <p>{t('skills.skillBenchmarkGeneration.thisVersionAlreadyHasExecutionOutcomeData')}</p>}
      {[[t('skills.skillBenchmarkGeneration.recallSamples'), result.created.routing], [t('skills.skillBenchmarkGeneration.executionOutcomeSamples'), result.created.outcome]].map(([label, items]) =>
        typeof label === 'string' && typeof items !== 'string' && items.length > 0 && <details key={label}>
          <summary className="cursor-pointer">{label}</summary>
          <ul className="list-inside list-disc">{items.map(item => <li key={item.id}>{item.query || item.id}</li>)}</ul>
        </details>)}
    </div>}
  </details>;
}

'use client';

import { useEffect, useId, useState } from 'react';
import { createEvaluationRequests } from '@/lib/api/evaluation-requests';
import type { DeviceSelection, ExperimentAgents } from '@/lib/api/evaluation-requests';
import { errorMessage } from '@/lib/errors/api-request';
import { useI18n } from '@/i18n/provider';

const api = createEvaluationRequests();
const field = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';

export function ExperimentAdvancedTarget({ projectId, reliability, scopedAgent, initialTarget, onChange }: {
  projectId: string; reliability: boolean; scopedAgent?: string;
  initialTarget?: { targetKey: string; selection: DeviceSelection };
  onChange: (value?: { targetKey: string; selection: DeviceSelection }) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(Boolean(initialTarget));
  const [agents, setAgents] = useState<ExperimentAgents>();
  const [identifier, setIdentifier] = useState(initialTarget
    ? initialTarget.targetKey + ':' + initialTarget.selection.clientId + ':' + initialTarget.selection.agent : '');
  const [model, setModel] = useState(initialTarget?.selection.model ?? '');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const active = new AbortController();
    api.agents(projectId, active.signal).then(value => {
      if (!active.signal.aborted) { setAgents(value); setError(''); }
    }).catch(failure => { if (!active.signal.aborted) setError(errorMessage(failure)); });
    return () => active.abort();
  }, [open, projectId]);

  const choices = agents?.agents.filter(entry => !scopedAgent || entry.name === scopedAgent).flatMap(entry => entry.targets.flatMap(target =>
    (reliability ? target.supportsFaultInjection : target.supportsGenericTrace)
      ? [{ id: target.targetKey + ':' + target.clientId + ':' + target.agent, entry, target }]
      : []
  )) ?? [];
  const selected = choices.find(choice => choice.id === identifier);

  function update(nextIdentifier: string, nextModel: string) {
    const choice = choices.find(item => item.id === nextIdentifier);
    if (!choice) { onChange(); return; }
    const { targetKey, clientId, platform, agent } = choice.target;
    onChange({ targetKey, selection: { clientId, platform, agent, model: nextModel || undefined } });
  }

  return <details className="rounded-md border border-border p-3 text-sm" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{t('evaluation.experimentAdvancedTarget.selectADeviceAgentAndModel')}</summary>
    <div className="mt-2 space-y-2">
      {!agents && !error && <p role="status" className="text-foreground-muted">{t('evaluation.experimentAdvancedTarget.loadingDevicesAndAgents')}</p>}
      {error && <p role="alert" className="break-words text-error">{error}</p>}
      {agents?.traceGenerationDiagnostics?.map((item, index) => <p key={item.code + ':' + index} className="break-words">
        {[item.host, item.platform, item.message, item.code].filter(Boolean).join(' · ')}
      </p>)}
      {agents && choices.length === 0 && <p className="text-foreground-muted">{t('evaluation.experimentAdvancedTarget.noDeviceAndAgentCombinationsAre')}</p>}
      {choices.length > 0 && <>
        <label htmlFor={id}>{t('evaluation.experimentAdvancedTarget.deviceAndAgent')}</label>
        <select id={id} className={field} value={identifier} onChange={event => {
          const value = event.target.value;
          setIdentifier(value);
          setModel('');
          update(value, '');
        }}>
          <option value="">{t('evaluation.experimentAdvancedTarget.useTheDefaultExecutionTarget')}</option>
          {choices.map(({ id: value, entry, target }) => <option key={value} value={value}>
            {entry.label || entry.name} · {target.platform} · {target.hostname || target.host || target.clientId}
          </option>)}
        </select>
      </>}
      {selected && <>
        {selected.entry.traces !== undefined && <p className="text-foreground-muted">
          {t('evaluation.experimentAdvancedTarget.previousTraces', {
            traces: selected.entry.traces, value2: selected.entry.frameworks.join(t('evaluation.shared.listSeparator')),
          })}
        </p>}
        {selected.target.models.length ? <label className="block space-y-1">{t('evaluation.experimentAdvancedTarget.model')}
          <select className={field} value={model} onChange={event => { setModel(event.target.value); update(identifier, event.target.value); }}>
            <option value="">{t('evaluation.experimentAdvancedTarget.deviceDefault')}</option>
            {selected.target.models.filter(item => item.id).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label> : <p className="text-foreground-muted">{t('evaluation.experimentAdvancedTarget.model')} · {t('evaluation.experimentAdvancedTarget.deviceDefault')}</p>}
      </>}
    </div>
  </details>;
}

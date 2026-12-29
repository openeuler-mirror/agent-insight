'use client';

import { useEffect } from 'react';
import type { ExecutionLimits, ExecutionTarget } from '@/lib/api/modules/evaluation/evaluation';
import type { DeviceSelection, ExperimentAgent, ExperimentAgentTarget } from '@/lib/api/modules/evaluation/evaluation-requests';
import { experimentAgentKey, supportsDatasetExecution } from '@/lib/modules/evaluation/experiment-agent-choices';
import { useI18n } from '@/i18n/provider';
import { ExperimentExecutionFields } from './ExperimentExecutionFields';

type Device = { targetKey: string; selection: DeviceSelection };

function deviceId(targetKey: string, selection: DeviceSelection) {
  return JSON.stringify([targetKey, selection.clientId, selection.platform, selection.agent]);
}

function selectDevice(target: ExperimentAgentTarget, model?: string): Device {
  const { targetKey, clientId, platform, agent } = target;
  return { targetKey, selection: { clientId, platform, agent, ...(model && { model }) } };
}

export function ExperimentAdvancedTarget({ agents, servers, scopedAgent, scopedHarness, limits, reliability, server, device,
  onChange, concurrency, onConcurrency, timeout, onTimeout, timeoutError }: {
  limits: ExecutionLimits; agents?: ExperimentAgent[]; servers: ExecutionTarget[]; scopedAgent: string; scopedHarness?: string; reliability: boolean;
  server: string; device?: Device; onChange(server: string, device?: Device): void;
  concurrency: number; onConcurrency(value: number): void; timeout: string; onTimeout(value: string): void; timeoutError?: string;
}) {
  const { t } = useI18n();
  const targets = agents?.flatMap(entry => entry.targets.filter(target =>
    (scopedHarness ? experimentAgentKey(target.platform, target.agent) === experimentAgentKey(scopedHarness, scopedAgent) : entry.name === scopedAgent) &&
    supportsDatasetExecution(target, reliability))) ?? [];
  const value = device ? deviceId(device.targetKey, device.selection) : server;
  const selected = targets.find(item => deviceId(item.targetKey, item) === value);
  const available = selected || servers.some(item => item.key === server);
  const first = targets[0];
  useEffect(() => {
    if (value || !agents) return;
    if (first) onChange('', selectDevice(first));
    else if (servers[0]) onChange(servers[0].key);
  }, [agents, first, servers, value, onChange]);
  const model = device?.selection.model ?? '';
  function changeClient(id: string) {
    const target = targets.find(item => deviceId(item.targetKey, item) === id);
    if (target) onChange('', selectDevice(target));
    else onChange(id);
  }
  const clientOptions = <>
    <option value="" disabled>{t('evaluation.benchmarkExperimentForm.selectAnExecutionTarget')}</option>
    {value && !available && <option value={value} disabled>{device?.selection.clientId ?? server} · {t('evaluation.benchmarkExperimentForm.unavailable')}</option>}
    {targets.map(item => <option key={deviceId(item.targetKey, item)} value={deviceId(item.targetKey, item)}>
      {item.hostname || item.host || item.clientId} · {item.platform}
    </option>)}
    {servers.map(item => <option key={item.key} value={item.key}>{item.key} · {item.version}</option>)}
  </>;
  const modelOptions = <>
    <option value="">{t('evaluation.benchmarkExperimentForm.useTheDeviceSDefaultModel')}</option>
    {model && !selected?.models.some(item => item.id === model) && <option value={model} disabled>{model} · {t('evaluation.benchmarkExperimentForm.unavailable')}</option>}
    {selected?.models.filter(item => item.id).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
  </>;
  return <ExperimentExecutionFields
    client={{ value, required: true, onChange: changeClient, children: clientOptions }}
    model={{ value: model, disabled: !selected || (!selected.models.length && !model), children: modelOptions,
      onChange: id => { if (selected) onChange('', selectDevice(selected, id)); } }}
    concurrency={concurrency} onConcurrency={onConcurrency} maxConcurrency={limits.maxConcurrency}
    timeoutLabel={t('evaluation.benchmarkExperimentForm.agentTimeoutSeconds')} timeout={timeout} onTimeout={onTimeout}
    minTimeout={limits.minTimeoutSeconds} maxTimeout={limits.maxTimeoutSeconds} timeoutError={timeoutError}
    hint={t('evaluation.experimentForm.executionTimeoutHint', { min: limits.minTimeoutSeconds, max: limits.maxTimeoutSeconds })} />;
}

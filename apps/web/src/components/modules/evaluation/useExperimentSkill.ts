'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '@/i18n/provider';
import type { DatasetVersion, EvaluatorDescriptor, EvaluatorRef, ExperimentDraft } from '@/lib/api/modules/evaluation/evaluation';
import type { DeviceSelection } from '@/lib/api/modules/evaluation/evaluation-requests';
import { createWorkbenchEvaluationApi, type WorkbenchAsset, type WorkbenchExperimentCatalog,
  type WorkbenchExperimentDraft } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { createOptimizationClient } from '@/lib/api/modules/optimization/optimization';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { createModelConfigClient } from '@/lib/api/modules/foundation/model-config/model-config';
import { useInsightRead } from '../../shared/feedback/InsightReadState';

const models = createModelConfigClient();
const workbench = createWorkbenchEvaluationApi();
const library = createOptimizationClient();
const k = 'evaluation.flow.';

export function useTriggerModelLabel(projectId: string, enabled: boolean) {
  const read = useCallback((signal: AbortSignal) => models.getSettings(projectId, signal), [projectId]);
  const settings = useInsightRead(read, enabled);
  return (id?: string) => {
    const model = settings?.data?.configs.find(item => item.id === id);
    return model ? [model.name, model.model].filter(Boolean).join(' · ') : id || '-';
  };
}

export function useExperimentSkill(projectId: string, dataset: DatasetVersion | undefined, device: DeviceSelection | undefined,
  selected: ReadonlySet<string>, enabled: boolean, metricRefresh: number, initial?: WorkbenchAsset & { model?: string; preset?: string; disabled?: boolean }) {
  const { t } = useI18n();
  const [off, setOff] = useState(Boolean(initial?.disabled));
  // A trigger dataset chooses its own Skill, independently of an ordinary run's optional override.
  const [pinned, setPinned] = useState<WorkbenchAsset | undefined>(initial && initial.preset !== 'trigger'
    ? { name: initial.name, version: initial.version } : undefined);
  const [triggerAsset, setTriggerAsset] = useState<WorkbenchAsset>();
  const [chosenModel, setModel] = useState(initial?.model ?? '');
  const [result, setResult] = useState<{ scope:string; catalog?: WorkbenchExperimentCatalog; error?: string }>();
  const trigger = Boolean(enabled && dataset?.tags.includes('skill-trigger'));
  const asset = trigger ? triggerAsset : pinned;
  const pin = Boolean(pinned);
  const modelLabel = useTriggerModelLabel(projectId, trigger);
  const active = enabled && (pin || trigger);
  const disabled = active && !trigger && off;
  const label = asset && (asset.name + ' · ' + (disabled ? t(k + 'disabledSkill') : 'v' + asset.version));
  const scope = JSON.stringify([projectId, asset?.name, asset?.version]);
  const triggerScope = trigger && dataset ? JSON.stringify([projectId, dataset.id, dataset.revision]) : undefined;
  const initialized = useRef<string | undefined>(undefined);
  const copied = useRef(initial?.preset === 'trigger' ? initial : undefined);
  const datasetVersion = Number(dataset?.tags.find(tag => tag.startsWith('skill-version:'))?.split(':')[1]);
  useEffect(() => {
    const name = triggerScope ? dataset?.targetSkill : undefined;
    if (!name) { initialized.current = undefined; return; }
    if (initialized.current === triggerScope) return;
    const version = copied.current?.name === name ? copied.current.version : datasetVersion;
    if (Number.isSafeInteger(version) && version > 0) {
      initialized.current = triggerScope;
      copied.current = undefined;
      setTriggerAsset({ name, version });
      return;
    }
    const request = new AbortController();
    library.listSkills(projectId, request.signal, undefined, { search: name }).then(data => {
      const skill = data.items.find(s => s.name === name);
      if (skill && !request.signal.aborted) {
        initialized.current = triggerScope;
        copied.current = undefined;
        setTriggerAsset({ name, version: skill.activeVersion });
      }
    }).catch(failure => { if (!request.signal.aborted) setResult({scope,error:errorMessage(failure)}); });
    return () => request.abort();
  }, [projectId, triggerScope, dataset?.targetSkill, datasetVersion, scope]);
  useEffect(() => {
    if (!active || !asset) return;
    const request = new AbortController();
    workbench.experiments(projectId, asset, request.signal).then(catalog => {
      if (!request.signal.aborted) setResult({ scope, catalog });
    }).catch(failure => { if (!request.signal.aborted) setResult({scope,error:errorMessage(failure)}); });
    return () => request.abort();
  }, [projectId, active, asset, scope, metricRefresh]);
  const catalog = result?.scope === scope ? result.catalog : undefined;
  const error = result?.scope === scope ? result.error : undefined;
  const deviceKey = device && [device.clientId, ...(device.platform === 'opencode' ? [] : [device.platform]), device.agent].join(':');
  const target = catalog?.executionTargets.find(option => option.supportsSkillSnapshot &&
    (trigger ? option.supportsTriggerRouting : option.key === deviceKey));
  const model = trigger ? target?.models.includes(chosenModel) ? chosenModel : target?.models[0] : device?.model;
  const preset = trigger ? 'trigger' : 'use-case';
  const options = catalog?.evaluators.filter(item => item.eligiblePresets.includes(preset)) ?? [];
  const required = options.find(option => option.key === 'preset-skill-trigger');
  const official = trigger && required ? { ...required, name:t(k+'triggerMetric'), required:[] } : undefined;
  const cases = dataset?.cases.filter(row => selected.has(row.id)) ?? [];
  const issue = !active ? '' : error || (!asset ? t(k+'chooseSkill') : !catalog ? t('common.loading')
    : dataset?.datasetKind && dataset.datasetKind !== 'ideal_output' ? t(k+'skillDataset')
    : trigger && (dataset?.targetSkill && dataset.targetSkill !== asset.name || !model || !official) ? t(k+'triggerMissing')
    : !target ? t(k + 'snapshot')
    : trigger && (!cases.some(row => row.values.should_trigger === true) || !cases.some(row => row.values.should_trigger === false)) ? t(k+'triggerRequired')
    : cases.some(row => !row.input.trim() || !row.expectedOutput.trim()) ? t(k+'refRequired')
    : cases.some(row => Array.isArray(row.values.turns) && row.values.turns.length > 1) ? t(k+'multiSkill') : '');

  async function create({ name, plan }: ExperimentDraft, evaluators: EvaluatorRef[], timeout: number, key: string, signal: AbortSignal) {
    if (!asset || !target || !dataset || issue) throw new Error(issue || t(k+'chooseSkill'));
    const agentVersion = !trigger && plan.mode === 'device_execute_then_score' ? plan.agentVersion : undefined;
    const draft: WorkbenchExperimentDraft = {
      ...(agentVersion && { agentVersion }),
      name, preset, ...(disabled && { disableSkill: true }), traceSource:'generate', dataset:{id:dataset.id,revision:dataset.revision,digest:dataset.digest},
      caseIds:cases.map(row => row.id), executionTarget:target.key, model,
      agentTimeoutSeconds:timeout, executionConcurrency:1, evaluators: evaluators.length ? evaluators : undefined,
    };
    return (await workbench.createExperiment(projectId,asset,draft,key,signal)).experiment;
  }
  const filter = (cards: EvaluatorDescriptor[]) => cards.filter(card => card.key !== required?.key && options.some(o => o.key === card.key && o.version === card.version));
  function reset() {
    setPinned(undefined);
    setTriggerAsset(undefined);
    setOff(false);
    copied.current = undefined;
  }
  return { active, disabled, setOff, label, modelLabel, pin, asset, setAsset: trigger ? setTriggerAsset : setPinned,
    reset, trigger, filter, target, model, setModel, issue, official, create };
}

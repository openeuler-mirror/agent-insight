'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { benchmarkExecutionIssue, skillBenchmarkTargets, supportsBenchmarkAgent } from '@/lib/modules/evaluation/experiment-agent-choices';
import type { DeviceSelection } from '@/lib/api/modules/evaluation/evaluation-requests';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { benchmarkPreparationReference, buildBenchmarkPlan, createBenchmarkClient, harborTimeoutOverride, perCaseTimeoutSeconds } from '@/lib/api/modules/evaluation/benchmark';
import type { BenchmarkAgentOptions, BenchmarkPlan, BenchmarkRuntimeDefinition, BenchmarkRuntimeParameter, BenchmarkSelection, BenchmarkTarget, EnvironmentTask, ReliabilitySelection } from '@/lib/api/modules/evaluation/benchmark';
import { recommendedMinTimeoutSeconds } from '@/lib/modules/evaluation/harbor-reliability';
import { createCustomEvaluatorApi } from '@/lib/api/modules/evaluation/custom-evaluators';
import type { DatasetVersion, EvaluatorDescriptor, EvaluatorRef } from '@/lib/api/modules/evaluation/evaluation';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createUiError } from '@/i18n/client-message';
import { useI18n } from '@/i18n/provider';
import { ExperimentExecutionFields } from './ExperimentExecutionFields';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';

const benchmarkApi = createBenchmarkClient();
const customEvaluatorApi = createCustomEvaluatorApi();
const field = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';
function RuntimeParameter({ definition, value, onChange }: {
  definition: BenchmarkRuntimeParameter;
  value: BenchmarkAgentOptions['values'][string] | undefined;
  onChange: (value: string | boolean | number | undefined) => void;
}) {
  const { t } = useI18n();
  const { label, description, type, required, choices, minimum, maximum, minLength, maxLength } = definition;
  return <label className="block space-y-1 text-sm">
    <span>{evaluationPublicText(label)}{required ? t('evaluation.benchmarkExperimentForm.required') : ''}</span>
    {type === 'boolean' ? <ChoiceSelect label={evaluationPublicText(label)} className="w-full"
      value={typeof value === 'boolean' ? String(value) : ''} required={required}
      onValueChange={nextValue => onChange(nextValue ? nextValue === 'true' : undefined)}>
      <option value="">{t('evaluation.benchmarkExperimentForm.useDefault')}</option><option value="true">{t('evaluation.benchmarkExperimentForm.yes')}</option><option value="false">{t('evaluation.benchmarkExperimentForm.no')}</option>
    </ChoiceSelect> : type === 'enum' ? <ChoiceSelect label={evaluationPublicText(label)} className="w-full"
      value={choices?.findIndex(choice => choice === value) ?? -1} required={required}
      onValueChange={nextValue => onChange(choices?.[Number(nextValue)])}>
      <option value="-1" disabled={required}>{t('evaluation.benchmarkExperimentForm.selectAParameter')}</option>
      {choices?.map((choice, index) => <option key={index} value={index}>{evaluationPublicText(String(choice))}</option>)}
    </ChoiceSelect> : <Input type={type === 'string' ? 'text' : 'number'} value={typeof value === 'number' || typeof value === 'string' ? value : ''}
      min={minimum} max={maximum} minLength={minLength} maxLength={maxLength} required={required}
      step={type === 'integer' ? 1 : 'any'}
      onChange={event => onChange(type === 'string' ? (event.target.value || undefined)
        : (event.target.value === '' ? undefined : event.target.valueAsNumber))} />}
    {description && <small className="block text-foreground-muted">{evaluationPublicText(description)}</small>}
  </label>;
}

export function useBenchmarkExperiment({ projectId, dataset, evaluators, initialPlan, agent, agentHarness, agentSkill,
  device, server, onDevice, timeoutInput, setTimeoutInput, concurrency, setConcurrency, caseIds, step, reliability, metricRefresh, onReady }: {
  projectId: string;
  dataset?: DatasetVersion;
  evaluators: EvaluatorDescriptor[];
  initialPlan?: BenchmarkPlan;
  agent: string;
  agentHarness?: string;
  device?: DeviceSelection;
  server: string;
  onDevice(device: DeviceSelection): void;
  timeoutInput?: string;
  setTimeoutInput(value: string): void;
  concurrency: number;
  setConcurrency(value: number): void;
  agentSkill?: BenchmarkSelection['agentSkill'];
  caseIds: ReadonlySet<string>;
  step: number;
  reliability?: ReliabilitySelection;
  metricRefresh?: number;
  onReady: () => void;
}) {
  const { t } = useI18n();
  const advanceOnReady = useRef(false);
  const [targetResponse, setTargetResponse] = useState<{ scope: string; items?: BenchmarkTarget[]; error?: string }>();
  const targetScope = dataset && JSON.stringify([projectId, dataset.id, dataset.revision, dataset.digest]);
  const currentResponse = targetResponse?.scope === targetScope ? targetResponse : undefined;
  const requiresSkill = Boolean(agentSkill);
  const requiresGroups = Boolean(agentSkill?.groups);
  const targets = useMemo(() => requiresSkill && currentResponse?.items
    ? skillBenchmarkTargets(currentResponse.items, requiresGroups) : currentResponse?.items, [currentResponse, requiresSkill, requiresGroups]);
  const targetError = currentResponse?.error;
  const benchmark = dataset?.benchmark;
  const isHarbor = benchmark?.adapterKey === 'harbor';
  const targetIndex = targets?.findIndex(item => item.clientId === device?.clientId && item.platform === device.platform) ?? -1;
  const supportsAgent = useCallback((item: BenchmarkTarget) => supportsBenchmarkAgent(item, agent, {
    harness: agentHarness, harbor: isHarbor, reliability: !!reliability,
  }), [agent, agentHarness, isHarbor, reliability]);
  const model = device?.model ?? '';
  const [runtimeKey, setRuntimeKey] = useState('');
  const [values, setValues] = useState<BenchmarkAgentOptions['values']>({});
  const [runtimeJson, setRuntimeJson] = useState('{}');
  const [customOptions, setCustomOptions] = useState<(EvaluatorRef & { name: string })[]>();
  const [customError, setCustomError] = useState('');
  const [preparationRefresh, refreshPreparation] = useState(0);
  const [preparation, setPreparation] = useState<{ selection: BenchmarkSelection; task: EnvironmentTask }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController>(undefined);
  const preparationRequest = useRef<{ content: string; key: string }>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  const taskId = preparation?.task.taskId;
  const checking = preparation?.task.state === 'checking' || preparation?.task.state === 'preparing';
  const pollTargets = step <= 2 && !checking && !busy;
  useEffect(() => {
    if (!dataset || !targetScope || checking || busy) return;
    const active = new AbortController();
    const { id, revision, digest } = dataset;
    const scope = targetScope;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const value = await benchmarkApi.targets(projectId, { id, revision, digest }, active.signal);
        if (!active.signal.aborted) setTargetResponse({ scope, items: value.items });
      } catch (failure) {
        if (!active.signal.aborted) setTargetResponse({ scope, error: errorMessage(failure) });
      } finally {
        if (pollTargets && !active.signal.aborted) timer = setTimeout(refresh, 10_000);
      }
    }
    void refresh();
    return () => { active.abort(); clearTimeout(timer); };
  }, [projectId, dataset, targetScope, pollTargets, checking, busy]);

  useEffect(() => {
    if (!taskId || !checking) return;
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let retries = 0;
    async function check(id: string) {
      try {
        const task = await benchmarkApi.preparation(projectId, id, active.signal);
        if (active.signal.aborted) return;
        retries = 0;
        setError('');
        setPreparation(previous => previous?.task.taskId === id ? { ...previous, task } : previous);
        if (task.state === 'checking' || task.state === 'preparing') {
          timer = setTimeout(() => void check(id), 1500);
        } else if (advanceOnReady.current) {
          advanceOnReady.current = false;
          if (task.state === 'ready') onReady();
        }
      } catch (failure) {
        if (active.signal.aborted) return;
        if (retries++ < 2 && (!(failure instanceof ApiRequestError) || failure.details.retryable)) {
          timer = setTimeout(() => void check(id), 1500);
        } else setError(errorMessage(failure));
      }
    }
    timer = setTimeout(() => void check(taskId), 1500);
    return () => { active.abort(); clearTimeout(timer); };
  }, [projectId, taskId, checking, preparationRefresh, onReady]);

  const target = targets?.[targetIndex];
  const selectedModels = target?.agentModels?.[agent] ?? target?.models ?? [];
  const runtimes = target && agent
    ? target.parameterDefinitions.filter(item => item.targets.some(value => value.platform === target.platform && value.agent === agent))
    : [];
  const runtime = runtimes.find(item => item.runtimeKey === runtimeKey) ?? runtimes[0];
  const usesTaskTimeout = isHarbor && !reliability;
  const commonTimeout = benchmark?.uniformAgentTimeoutSeconds;
  const timeoutSeconds = usesTaskTimeout
    ? harborTimeoutOverride(timeoutInput ?? '', commonTimeout)
    : perCaseTimeoutSeconds(timeoutInput);
  const mixedTimeouts = commonTimeout === undefined && benchmark?.mixedAgentTimeouts === true;
  const timeoutPlaceholder = mixedTimeouts ? t('evaluation.benchmarkExperimentForm.default') : commonTimeout?.toString();
  const timeoutLabel = t(usesTaskTimeout ? 'evaluation.benchmarkExperimentForm.agentTimeoutSeconds' : 'evaluation.benchmarkExperimentForm.timeoutPerCaseSeconds');
  const timeoutDisplay = timeoutSeconds?.toString() ?? timeoutPlaceholder ?? '—';
  const supportsAdditional = benchmark?.supportsAdditionalEvaluators;
  const supportsCustom = supportsAdditional && isHarbor && !reliability;
  const recommendedMinTimeout = isHarbor ? recommendedMinTimeoutSeconds(dataset?.cases ?? [], caseIds) : undefined;
  useEffect(() => {
    if (step !== 3 || !supportsCustom) return;
    const active = new AbortController();
    setCustomOptions(undefined);
    setCustomError('');
    async function load() {
      const { evaluators } = await customEvaluatorApi.list(projectId, active.signal);
      const entries = evaluators.filter(item => item.status === 'ready' && item.evaluatorType === 'LLM');
      const options: (EvaluatorRef & { name: string })[] = [];
      for (let index = 0; index < entries.length && !active.signal.aborted; index += 8) {
        const batch = await Promise.allSettled(entries.slice(index, index + 8).map(async item => {
          const preferred = initialPlan?.additionalEvaluators?.find(ref => ref.key === item.id);
          const { selected, publishedVersion } = await customEvaluatorApi.readVersion(projectId, item.id, preferred?.version, active.signal);
          const definition = selected.evaluator;
          const prompt = (definition.llmConfig?.systemPrompt ?? '') + '\n' + (definition.llmConfig?.userPrompt ?? '');
          if (!publishedVersion || selected.version > publishedVersion || definition.status !== 'ready' ||
              definition.evaluatorType !== 'LLM' || /\{\{\s*reference_output\s*\}\}/u.test(prompt)) return;
          return { key: item.id, version: selected.id, name: definition.name };
        }));
        for (const item of batch) if (item.status === 'fulfilled' && item.value) options.push(item.value);
        if (!active.signal.aborted && batch.some(item => item.status === 'rejected')) {
          setCustomError(t('evaluation.benchmarkExperimentForm.customEvaluatorsUnavailable'));
        }
      }
      if (!active.signal.aborted) setCustomOptions(options);
    }
    void load().catch(() => {
      if (!active.signal.aborted) {
        setCustomError(t('evaluation.benchmarkExperimentForm.customEvaluatorsUnavailable'));
        setCustomOptions([]);
      }
    });
    return () => active.abort();
  }, [initialPlan, projectId, step, supportsCustom, metricRefresh, t]);
  const builtinOptions = evaluators.filter(item => item.source !== 'custom' && item.key !== 'skill-trigger-analyzer' && !item.key.startsWith('benchmark:') && item.key !== benchmark?.evaluatorKey &&
    !item.required.includes('reference'));
  const evaluatorOptions = [...builtinOptions, ...(supportsCustom ? customOptions ?? [] : []).filter(item =>
    !builtinOptions.some(ref => ref.key === item.key && ref.version === item.version)).map(item => ({ ...item, required: [] }))];
  const resetPreparation = useCallback(() => {
    advanceOnReady.current = false;
    const active = pending.current;
    if (active) {
      active.abort();
      pending.current = undefined;
      setBusy(false);
    }
    setPreparation(undefined);
    setError('');
  }, []);

  const configure = useCallback((definition?: BenchmarkRuntimeDefinition) => {
    setRuntimeKey(definition?.runtimeKey ?? '');
    setValues(Object.fromEntries((definition?.parameters ?? []).flatMap(parameter =>
      parameter.default === undefined ? [] : [[parameter.key, parameter.default]])));
    setRuntimeJson(JSON.stringify(definition?.configuration?.defaults ?? {}, null, 2));
    resetPreparation();
  }, [resetPreparation]);

  const selectTarget = useCallback((next: BenchmarkTarget) => {
    const models = next.agentModels?.[agent] ?? next.models;
    onDevice({ clientId: next.clientId, platform: next.platform, agent,
      ...(isHarbor && models.length === 1 && { model: models[0] }) });
    resetPreparation();
  }, [agent, isHarbor, onDevice, resetPreparation]);

  // Only offer a default on the configuration step. Never replace the user's host on dataset selection or refresh.
  useEffect(() => {
    if (step !== 1 || device || server || !agent) return;
    const first = targets?.find(item => supportsAgent(item) && (item.ready || item.canPrepare));
    if (first) selectTarget(first);
  }, [step, device, server, agent, targets, selectTarget, supportsAgent]);

  const runtimeScope = useRef('');
  const copiedOptions = useRef(initialPlan?.agentOptions);
  useEffect(() => {
    if (!target || !supportsAgent(target) || busy || checking) return;
    const scope = JSON.stringify([targetScope, target.clientId, target.platform, agent]);
    if (scope === runtimeScope.current) return;
    runtimeScope.current = scope;
    if (runtimes.length) configure(runtimes[0]);
    const options = copiedOptions.current;
    copiedOptions.current = undefined;
    if (options && initialPlan?.clientId === target.clientId && initialPlan.platform === target.platform && initialPlan.agent === agent) {
      setRuntimeKey(options.runtimeKey);
      setValues(options.values);
      setRuntimeJson(JSON.stringify(options.values, null, 2));
    }
  }, [targetScope, target, agent, runtimes, initialPlan, configure, supportsAgent, busy, checking]);

  function resetDataset() {
    preparationRequest.current = undefined;
    runtimeScope.current = '';
    copiedOptions.current = undefined;
    setTargetResponse(undefined);
    setCustomOptions(undefined);
    setCustomError('');
    configure();
  }

  function selection(selectedTarget: BenchmarkTarget | undefined, agentLabel = agent): BenchmarkSelection {
    const issue = benchmarkExecutionIssue(selectedTarget, agent, { harness: agentHarness, model, harbor: isHarbor, reliability: !!reliability });
    if (issue || !selectedTarget || !dataset || !benchmark) {
      throw createUiError('evaluation.flow.' + (issue ?? 'hostUnavailable'), undefined, { agent: agentLabel, dataset: dataset?.name ?? '' });
    }
    let agentOptions: BenchmarkAgentOptions | undefined;
    if (runtime) {
      let parameters = values;
      if (runtime.configuration) {
        try {
          const parsed: unknown = JSON.parse(runtimeJson);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
          parameters = parsed as BenchmarkAgentOptions['values'];
        } catch {
          throw createUiError('evaluation.benchmarkExperimentForm.runtimeParametersMustBeAJson', 'WEB_BENCHMARK_RUNTIME_JSON');
        }
      } else if (runtime.parameters.some(parameter => parameter.required &&
        (!Object.hasOwn(parameters, parameter.key) || parameters[parameter.key] === ''))) {
        throw createUiError('evaluation.benchmarkExperimentForm.enterTheRequiredRuntimeParameters', 'WEB_BENCHMARK_RUNTIME_REQUIRED');
      }
      agentOptions = {
        runtimeKey: runtime.runtimeKey, definitionDigest: runtime.definitionDigest, values: parameters,
        ...(runtime.configuration && { version: 2 }),
      };
    }
    return {
      caseIds: dataset.cases.filter(item => caseIds.has(item.id)).map(item => item.id),
      clientId: selectedTarget.clientId, platform: selectedTarget.platform, agent, model, ...(timeoutSeconds !== undefined && { timeoutSeconds }), concurrency, agentOptions,
      executionProfileDigest: selectedTarget.executionProfile?.definitionDigest,
      ...(agentSkill && { agentSkill }),
      ...(reliability && { reliability }),
    };
  }

  async function continueAfterPreparation(agentLabel: string) {
    if (!dataset || !benchmark || !targetScope || pending.current || checking) return;
    setError('');
    const active = new AbortController();
    pending.current = active;
    setBusy(true);
    try {
      const { items } = await benchmarkApi.targets(projectId, dataset, active.signal);
      if (active.signal.aborted) return;
      setTargetResponse({ scope: targetScope, items });
      const available = requiresSkill ? skillBenchmarkTargets(items, requiresGroups) : items;
      const current = available.find(item => item.clientId === device?.clientId && item.platform === device.platform);
      const selected = selection(current, agentLabel);
      buildBenchmarkPlan(dataset, benchmark.adapterKey, benchmark.evaluatorKey, selected);
      if (benchmarkPreparationReference(preparation, selected)) { onReady(); return; }
      if (!current?.canPrepare) throw createUiError('evaluation.benchmarkExperimentForm.prepareTheEnvironmentForTheSelected', 'WEB_BENCHMARK_ENVIRONMENT');
      if (selected.caseIds.length > 500) throw createUiError('evaluation.benchmarkExperimentForm.prepareUpToCasesAtA', 'WEB_BENCHMARK_PREPARATION_LIMIT');
      advanceOnReady.current = true;
      const content = JSON.stringify(selected);
      if (preparationRequest.current?.content !== content) preparationRequest.current = { content, key: requestUuid() };
      const task = await benchmarkApi.prepare(projectId, dataset, selected, preparationRequest.current.key, active.signal);
      if (!active.signal.aborted) {
        preparationRequest.current = undefined;
        setPreparation({ selection: selected, task });
        if (task.state !== 'checking' && task.state !== 'preparing' && advanceOnReady.current) {
          advanceOnReady.current = false;
          if (task.state === 'ready') onReady();
        }
      }
    } catch (failure) {
      if (!active.signal.aborted) {
        advanceOnReady.current = false;
        setError(errorMessage(failure));
      }
    } finally {
      if (pending.current === active) pending.current = undefined;
      if (!active.signal.aborted) setBusy(false);
    }
  }

  function makePlan(additionalEvaluators: EvaluatorRef[]) {
    if (!dataset || benchmark?.status !== 'ready') throw createUiError('evaluation.benchmarkExperimentForm.theDatasetIsNotReady', 'WEB_BENCHMARK_DATASET_UNREADY');
    const selected = selection(target);
    const environment = benchmarkPreparationReference(preparation, selected);
    if (!environment) throw createUiError('evaluation.benchmarkExperimentForm.prepareTheEnvironmentForTheSelected', 'WEB_BENCHMARK_ENVIRONMENT');
    const plan = buildBenchmarkPlan(dataset, benchmark.adapterKey, benchmark.evaluatorKey, selected, environment);
    return { ...plan, ...(additionalEvaluators.length && { additionalEvaluators }) };
  }

  const officialName = benchmark?.presentation?.evaluator?.displayName ?? (isHarbor
    ? t('evaluation.experimentDataset.evaluatorName', { name: benchmark.displayName }) : t('evaluation.experimentForm.officialDatasetEvaluator'));
  const clientOptions = <>
    <option value="-1" disabled>{device && !target
      ? device.clientId + ' · ' + t('evaluation.benchmarkExperimentForm.unavailable')
      : t('evaluation.benchmarkExperimentForm.selectAnExecutionTarget')}</option>
    {targets?.map((item, index) => (supportsAgent(item) || index === targetIndex) &&
      <option key={item.clientId + ':' + item.platform} value={index} disabled={!supportsAgent(item) || (!item.ready && !item.canPrepare)}>
        {evaluationPublicText(item.name)} · {evaluationPublicText(item.platform)}
        {item.hostname && item.hostname !== item.name ? ' · ' + evaluationPublicText(item.hostname) : ''} · {t(!supportsAgent(item)
          ? 'evaluation.benchmarkExperimentForm.unavailable' : item.ready
          ? 'evaluation.benchmarkExperimentForm.ready' : item.canPrepare ? 'evaluation.benchmarkExperimentForm.setupRequired' : 'evaluation.benchmarkExperimentForm.unavailable')}
      </option>)}
  </>;
  const modelOptions = <>
    <option value="">{t(isHarbor ? 'evaluation.benchmarkExperimentForm.selectHarborModel' : 'evaluation.benchmarkExperimentForm.useTheDeviceSDefaultModel')}</option>
    {model && !selectedModels.includes(model) && <option value={model} disabled>{model}</option>}
    {selectedModels.map(value => <option key={value} value={value}>{evaluationPublicText(value)}</option>)}
  </>;
  const executionFields = <>
    {benchmark?.presentation?.execution?.notice &&
      <p className="text-sm text-foreground-muted">{evaluationPublicText(benchmark.presentation.execution.notice)}</p>}
    <ExperimentExecutionFields
      client={{ value: String(targetIndex), required: true, onChange: value => {
        const next = targets?.[Number(value)];
        if (next) selectTarget(next);
      }, children: clientOptions }}
      model={{ value: model, disabled: !target || !supportsAgent(target), required: isHarbor, onChange: value => {
        if (device) onDevice({ ...device, model: value || undefined });
        resetPreparation();
      }, children: modelOptions }}
      concurrency={concurrency} maxConcurrency={1024} onConcurrency={value => { setConcurrency(value); resetPreparation(); }}
      timeoutLabel={timeoutLabel} timeout={timeoutInput ?? (usesTaskTimeout ? '' : 900)} taskTimeout={usesTaskTimeout}
      maxTimeout={usesTaskTimeout ? 86400 : 3600} placeholder={usesTaskTimeout ? timeoutPlaceholder : undefined}
      showTaskValue={usesTaskTimeout && commonTimeout !== undefined} onTimeout={value => { setTimeoutInput(value); resetPreparation(); }}
      hint={(usesTaskTimeout || recommendedMinTimeout !== undefined) && <>
        {usesTaskTimeout && <p>{t(mixedTimeouts ? 'evaluation.benchmarkExperimentForm.agentTimeoutHint' : 'evaluation.benchmarkExperimentForm.agentTimeoutRange')}</p>}
        {recommendedMinTimeout !== undefined && <small>{t('evaluation.benchmarkExperimentForm.recommendedMinTimeout', { seconds: recommendedMinTimeout })}</small>}
      </>} />
    {targetError && <p role="alert" className="text-sm text-error">{targetError}</p>}
    {!targets && !targetError && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.benchmarkExperimentForm.loadingExecutionTargets')}</p>}
    {targets?.filter(item => supportsAgent(item)).flatMap(item => item.unavailableReasons.map(reason =>
      <p key={item.clientId + ':' + item.platform + ':' + reason} className="text-sm text-foreground-muted">{evaluationPublicText(item.name)} · {evaluationPublicText(reason)}</p>))}
    {target && <>
      {target.executionProfile && <p className="text-sm text-foreground-muted">{t('evaluation.benchmarkExperimentForm.runConfiguration', { key: evaluationPublicText(target.executionProfile.label ?? target.executionProfile.key) })}</p>}
      {runtimes.length > 1 && <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.runtimeParameterTemplate')}
        <ChoiceSelect label={t('evaluation.benchmarkExperimentForm.runtimeParameterTemplate')} className="w-full" value={runtime?.runtimeKey ?? ''}
          onValueChange={nextValue => configure(runtimes.find(item => item.runtimeKey === nextValue))}>
          {runtimes.map(item => <option key={item.runtimeKey} value={item.runtimeKey}>{evaluationPublicText(item.displayName)}</option>)}
        </ChoiceSelect>
      </label>}
      {runtime && <fieldset className="space-y-3 rounded-md border border-border px-3 py-2">
        <legend className="px-1 text-sm font-medium">{evaluationPublicText(runtime.displayName)}</legend>
        {runtime.presets.length > 0 && <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.applyPreset')}
          <ChoiceSelect key={runtime.runtimeKey} label={t('evaluation.benchmarkExperimentForm.applyPreset')} className="w-full" defaultValue=""
            onValueChange={nextValue => {
              const preset = runtime.presets.find(item => item.key === nextValue);
              if (!preset) { configure(runtime); return; }
              setValues(previous => ({ ...previous, ...preset.values }));
              setRuntimeJson(JSON.stringify(preset.values, null, 2));
              resetPreparation();
            }}>
            <option value="">{t('evaluation.benchmarkExperimentForm.default')}</option>
            {runtime.presets.map(item => <option key={item.key} value={item.key}>{evaluationPublicText(item.label)}</option>)}
          </ChoiceSelect></label>}
        {runtime.configuration ? <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.runtimeParametersJson')}
          <textarea className={field + ' font-mono'} value={runtimeJson} rows={6}
            onChange={event => { setRuntimeJson(event.target.value); resetPreparation(); }} required />
        </label> : runtime.parameters.map(parameter => <RuntimeParameter key={parameter.key} definition={parameter}
          value={values[parameter.key]} onChange={value => {
            setValues(previous => {
              const next = { ...previous };
              if (value === undefined) { delete next[parameter.key]; return next; }
              return { ...next, [parameter.key]: value };
            });
            resetPreparation();
          }} />)}
      </fieldset>}
    </>}
  </>;
  const preparationStatus = <>
    {preparation && <div aria-live="polite" className="space-y-1 text-sm">
      <p role={preparation.task.state === 'failed' || preparation.task.state === 'needs_action' ? 'alert' : 'status'}>
        {preparation.task.state === 'checking' ? t(preparation.task.phase === 'queued'
          ? 'evaluation.benchmarkExperimentForm.preparationQueued' : 'evaluation.benchmarkExperimentForm.preparationChecking')
          : preparation.task.state === 'ready' ? t('evaluation.benchmarkExperimentForm.preparationReady')
            : preparation.task.issues.length ? t('evaluation.benchmarkExperimentForm.preparationNeedsAction')
              : evaluationPublicText(preparation.task.message)}{!isHarbor && ` · ${preparation.task.taskId}`}
        {(preparation.task.state === 'failed' || preparation.task.state === 'needs_action') && !preparation.task.issues.length && ' · WEB_BENCHMARK_ENVIRONMENT'}
      </p>
      {preparation.task.issues.map(issue => {
        const key = 'evaluation.benchmarkExperimentForm.preparationIssue.' + issue.code;
        const message = t(key);
        return <p key={issue.code} className="text-error">{message === key ? evaluationPublicText(issue.message) : message} · {evaluationPublicText(issue.code)}</p>;
      })}
    </div>}
    {checking && error && <Button type="button" size="sm" variant="outline"
      onClick={() => { setError(''); refreshPreparation(value => value + 1); }}>{t('evaluation.benchmarkExperimentForm.refreshSetupProgress')}</Button>}
  </>;

  return {
    targets, targetError, official: benchmark && { key: benchmark.evaluatorKey, version: '1', required: [],
      name: evaluationPublicText(officialName),
      description: benchmark.presentation?.evaluator?.description && evaluationPublicText(benchmark.presentation.evaluator.description) },
    evaluatorOptions, customOptions, customError, supportsAdditional, supportsCustom, target, model, concurrency, timeoutLabel, timeoutDisplay,
    checking: checking || busy, executionFields, preparationStatus, error, setError,
    resetPreparation, resetDataset, continueAfterPreparation, makePlan,
  };
}

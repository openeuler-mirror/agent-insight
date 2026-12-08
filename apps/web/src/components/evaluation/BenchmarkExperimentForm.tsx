'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { benchmarkColumnText, benchmarkPreparationReference, buildBenchmarkPlan, createBenchmarkClient } from '@/lib/api/benchmark';
import type { BenchmarkAgentOptions, BenchmarkPlan, BenchmarkRuntimeDefinition, BenchmarkRuntimeParameter, BenchmarkSelection, BenchmarkTarget, EnvironmentTask } from '@/lib/api/benchmark';
import { createEvaluationClient } from '@/lib/api/evaluation';
import { createCustomEvaluatorApi } from '@/lib/api/custom-evaluators';
import type { DatasetVersion, EvaluatorDescriptor, EvaluatorRef } from '@/lib/api/evaluation';
import { ApiRequestError, errorMessage } from '@/lib/errors/api-request';
import { useI18n } from '@/i18n/provider';
import { ExperimentStepper, experimentSteps } from './ExperimentStepper';

const benchmarkApi = createBenchmarkClient();
const experiments = createEvaluationClient();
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
    <span>{label}{required ? t('evaluation.benchmarkExperimentForm.required') : ''}</span>
    {type === 'boolean' ? <select className={field} value={typeof value === 'boolean' ? String(value) : ''} required={required}
      onChange={event => onChange(event.target.value ? event.target.value === 'true' : undefined)}>
      <option value="">{t('evaluation.benchmarkExperimentForm.useDefault')}</option><option value="true">{t('evaluation.benchmarkExperimentForm.yes')}</option><option value="false">{t('evaluation.benchmarkExperimentForm.no')}</option>
    </select> : type === 'enum' ? <select className={field}
      value={choices?.findIndex(choice => choice === value) ?? -1} required={required}
      onChange={event => onChange(choices?.[Number(event.target.value)])}>
      <option value="-1" disabled={required}>{t('evaluation.benchmarkExperimentForm.selectAParameter')}</option>
      {choices?.map((choice, index) => <option key={index} value={index}>{String(choice)}</option>)}
    </select> : <Input type={type === 'string' ? 'text' : 'number'} value={typeof value === 'number' || typeof value === 'string' ? value : ''}
      min={minimum} max={maximum} minLength={minLength} maxLength={maxLength} required={required}
      step={type === 'integer' ? 1 : 'any'}
      onChange={event => onChange(type === 'string' ? (event.target.value || undefined)
        : (event.target.value === '' ? undefined : event.target.valueAsNumber))} />}
    {description && <small className="block text-foreground-muted">{description}</small>}
  </label>;
}

export function BenchmarkExperimentForm({ projectId, dataset, evaluators, children, initialPlan, initialName }: {
  projectId: string;
  dataset: DatasetVersion;
  evaluators: EvaluatorDescriptor[];
  children: ReactNode;
  initialPlan?: BenchmarkPlan;
  initialName?: string;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [name, setName] = useState(initialName ?? '');
  const advanceOnReady = useRef(false);
  const [targets, setTargets] = useState<BenchmarkTarget[]>();
  const [targetIndex, setTargetIndex] = useState(-1);
  const refreshSelection = useRef<BenchmarkTarget>(undefined);
  const [agent, setAgent] = useState('');
  const [model, setModel] = useState('');
  const [runtimeKey, setRuntimeKey] = useState('');
  const [values, setValues] = useState<BenchmarkAgentOptions['values']>({});
  const [runtimeJson, setRuntimeJson] = useState('{}');
  const [timeoutSeconds, setTimeoutSeconds] = useState(initialPlan?.timeoutSeconds ?? (dataset.benchmark?.adapterKey === 'harbor' ? 600 : 900));
  const [concurrency, setConcurrency] = useState(initialPlan?.concurrency ?? 1);
  const [additionalEvaluators, setAdditionalEvaluators] = useState<EvaluatorRef[]>(initialPlan?.additionalEvaluators ?? []);
  const [customOptions, setCustomOptions] = useState<(EvaluatorRef & { name: string })[]>();
  const [customError, setCustomError] = useState('');
  const [preparationRefresh, refreshPreparation] = useState(0);
  const [query, setQuery] = useState('');
  const [caseIds, setCaseIds] = useState<string[]>(initialPlan?.caseIds ?? []);
  const [preparation, setPreparation] = useState<{ selection: BenchmarkSelection; task: EnvironmentTask }>();
  const [saved, setSaved] = useState<string>();
  const [draftId, setDraftId] = useState<string>();
  const restoredTarget = useRef(false);
  const [error, setError] = useState('');
  const [targetError, setTargetError] = useState('');
  const [revision, refreshTargets] = useState(0);
  const [busy, setBusy] = useState<'preparing' | 'creating'>();
  const pending = useRef<AbortController>(undefined);
  const preparationRequest = useRef<{ content: string; key: string }>(undefined);
  const request = useRef<{ content: string; key: string; startKey: string }>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    const active = new AbortController();
    const { id, revision, digest } = dataset;
    benchmarkApi.targets(projectId, { id, revision, digest }, active.signal).then(value => {
      if (active.signal.aborted) return;
      const preserved = refreshSelection.current;
      if (preserved) {
        refreshSelection.current = undefined;
        const index = value.items.findIndex(item => item.clientId === preserved.clientId && item.platform === preserved.platform);
        setTargets(index < 0 ? [...value.items, { ...preserved, ready: false, canPrepare: false }] : value.items);
        setTargetIndex(index < 0 ? value.items.length : index);
        return;
      }
      setTargets(value.items);
      if (initialPlan && !restoredTarget.current) {
        restoredTarget.current = true;
        const index = value.items.findIndex(item => item.clientId === initialPlan.clientId && item.platform === initialPlan.platform &&
          item.agents.includes(initialPlan.agent));
        if (index < 0) return;
        setTargetIndex(index);
        setAgent(initialPlan.agent);
        setModel(initialPlan.model);
        const options = initialPlan.agentOptions;
        if (options) {
          setRuntimeKey(options.runtimeKey);
          setValues(options.values);
          setRuntimeJson(JSON.stringify(options.values, null, 2));
        }
      }
    }).catch(failure => { if (!active.signal.aborted) setTargetError(errorMessage(failure)); });
    return () => active.abort();
  }, [projectId, dataset, revision, initialPlan]);

  const taskId = preparation?.task.taskId;
  const checking = preparation?.task.state === 'checking' || preparation?.task.state === 'preparing';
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
          if (task.state === 'ready') setStep(current => current === 2 ? 3 : current);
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
  }, [projectId, taskId, checking, preparationRefresh]);

  const target = targets?.[targetIndex];
  const selectedModels = target?.agentModels?.[agent] ?? target?.models ?? [];
  const runtimes = target && agent
    ? target.parameterDefinitions.filter(item => item.targets.some(value => value.platform === target.platform && value.agent === agent))
    : [];
  const runtime = runtimes.find(item => item.runtimeKey === runtimeKey) ?? runtimes[0];
  const benchmark = dataset.benchmark;
  const supportsAdditional = benchmark?.supportsAdditionalEvaluators;
  useEffect(() => {
    if (step !== 4 || !supportsAdditional) return;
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
  }, [initialPlan, projectId, step, supportsAdditional, t]);
  const builtinOptions = evaluators.filter(item => !item.key.startsWith('benchmark:') && item.key !== benchmark?.evaluatorKey &&
    !item.required.includes('reference')).map(item => ({ key: item.key, version: item.version, name: item.key }));
  const evaluatorOptions = [...builtinOptions, ...(customOptions ?? []).filter(item =>
    !builtinOptions.some(ref => ref.key === item.key && ref.version === item.version))];
  const searchPaths = benchmark?.presentation?.caseTable.searchPaths.length
    ? benchmark.presentation.caseTable.searchPaths : ['externalCaseId', 'input'];
  const matched = dataset.cases.filter(item => !query.trim() ||
    searchPaths.some(path => benchmarkColumnText(item, path).toLowerCase().includes(query.trim().toLowerCase())));

  function resetPreparation() {
    advanceOnReady.current = false;
    setPreparation(undefined);
  }

  function configure(definition?: BenchmarkRuntimeDefinition) {
    setRuntimeKey(definition?.runtimeKey ?? '');
    setValues(Object.fromEntries((definition?.parameters ?? []).flatMap(parameter =>
      parameter.default === undefined ? [] : [[parameter.key, parameter.default]])));
    setRuntimeJson(JSON.stringify(definition?.configuration?.defaults ?? {}, null, 2));
    resetPreparation();
  }

  function selectTarget(index: number, chosenAgent?: string) {
    const next = targets?.[index];
    const nextAgent = chosenAgent ?? next?.agents[0] ?? '';
    setTargetIndex(index);
    setAgent(nextAgent);
    const models = next?.agentModels?.[nextAgent] ?? next?.models ?? [];
    setModel(dataset.benchmark?.adapterKey === 'harbor' && models.length === 1 ? models[0] : '');
    configure(next?.parameterDefinitions.find(item =>
      item.targets.some(value => value.platform === next.platform && value.agent === nextAgent)));
  }

  function selection(): BenchmarkSelection {
    if (!target || !benchmark) throw new Error(t('evaluation.benchmarkExperimentForm.noExecutionTargetsAreAvailableFor') + ' · WEB_BENCHMARK_TARGET');
    if (benchmark.adapterKey === 'harbor' && !selectedModels.includes(model)) {
      throw new Error(t('evaluation.benchmarkExperimentForm.selectHarborModel'));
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
          throw new Error(t('evaluation.benchmarkExperimentForm.runtimeParametersMustBeAJson') + ' · WEB_BENCHMARK_RUNTIME_JSON');
        }
      } else if (runtime.parameters.some(parameter => parameter.required &&
        (!Object.hasOwn(parameters, parameter.key) || parameters[parameter.key] === ''))) {
        throw new Error(t('evaluation.benchmarkExperimentForm.enterTheRequiredRuntimeParameters') + ' · WEB_BENCHMARK_RUNTIME_REQUIRED');
      }
      agentOptions = {
        runtimeKey: runtime.runtimeKey, definitionDigest: runtime.definitionDigest, values: parameters,
        ...(runtime.configuration && { version: 2 }),
      };
    }
    return {
      caseIds: dataset.cases.filter(item => caseIds.includes(item.id)).map(item => item.id),
      clientId: target.clientId, platform: target.platform, agent, model, timeoutSeconds, concurrency, agentOptions,
      executionProfileDigest: target.executionProfile?.definitionDigest,
    };
  }

  async function prepare() {
    if (pending.current) return;
    setError('');
    const active = new AbortController();
    pending.current = active;
    setBusy('preparing');
    try {
      const selected = selection();
      if (selected.caseIds.length > 500) throw new Error(t('evaluation.benchmarkExperimentForm.prepareUpToCasesAtA') + ' · WEB_BENCHMARK_PREPARATION_LIMIT');
      if (!benchmark) throw new Error(t('evaluation.benchmarkExperimentForm.theDatasetIsMissingItsBenchmark') + ' · WEB_BENCHMARK_DATASET');
      buildBenchmarkPlan(dataset, benchmark.adapterKey, benchmark.evaluatorKey, selected);
      const content = JSON.stringify(selected);
      if (preparationRequest.current?.content !== content) preparationRequest.current = { content, key: crypto.randomUUID() };
      const task = await benchmarkApi.prepare(projectId, dataset, selected, preparationRequest.current.key, active.signal);
      if (!active.signal.aborted) {
        preparationRequest.current = undefined;
        setPreparation({ selection: selected, task });
        if (task.state !== 'checking' && task.state !== 'preparing' && advanceOnReady.current) {
          advanceOnReady.current = false;
          if (task.state === 'ready') setStep(current => current === 2 ? 3 : current);
        }
      }
    } catch (failure) {
      advanceOnReady.current = false;
      if (!active.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!active.signal.aborted) setBusy(undefined);
    }
  }

  function navigate(step: number) {
    advanceOnReady.current = false;
    setError('');
    setStep(step);
  }

  function nextStep() {
    if (pending.current || (step === 2 && checking) || benchmark?.status !== 'ready') return;
    if (step === 1 && !name.trim()) {
      setError(t('evaluation.benchmarkExperimentForm.enterAnExperimentName') + ' · WEB_BENCHMARK_NAME');
      return;
    }
    if (step === 2) {
      try {
        const selected = selection();
        buildBenchmarkPlan(dataset, benchmark.adapterKey, benchmark.evaluatorKey, selected);
        if (!benchmarkPreparationReference(preparation, selected)) {
          if (!target?.canPrepare) {
            throw new Error(t('evaluation.benchmarkExperimentForm.prepareTheEnvironmentForTheSelected') + ' · WEB_BENCHMARK_ENVIRONMENT');
          }
          advanceOnReady.current = true;
          void prepare();
          return;
        }
      } catch (failure) {
        setError(errorMessage(failure));
        return;
      }
    }
    navigate(step + 1);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step < 4) { nextStep(); return; }
    if (pending.current || benchmark?.status !== 'ready' || !target || !name.trim()) return;
    setError('');
    const active = new AbortController();
    pending.current = active;
    setBusy('creating');
    try {
      const selected = selection();
      const environment = benchmarkPreparationReference(preparation, selected);
      if (!environment) {
        throw new Error(t('evaluation.benchmarkExperimentForm.prepareTheEnvironmentForTheSelected') + ' · WEB_BENCHMARK_ENVIRONMENT');
      }
      const plan = buildBenchmarkPlan(
        { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
        benchmark.adapterKey, benchmark.evaluatorKey, selected, environment,
      );
      const draft = { name: name.trim(), plan: { ...plan, ...(additionalEvaluators.length && { additionalEvaluators }) } };
      const content = JSON.stringify(draft);
      if (request.current?.content !== content) request.current = { content, key: crypto.randomUUID(), startKey: crypto.randomUUID() };
      const created = await experiments.createExperiment(projectId, draft, request.current.key, active.signal);
      if (active.signal.aborted) return;
      setDraftId(created.id);
      await experiments.startExperiment(projectId, created.id, request.current.startKey, active.signal);
      if (active.signal.aborted) return;
      setSaved(created.id);
      router.push('/experiments/' + encodeURIComponent(created.id));
    } catch (failure) {
      if (!active.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!active.signal.aborted) setBusy(undefined);
    }
  }

  const summaries = [
    dataset.name,
    target ? target.name + ' · ' + agent : t('evaluation.experimentForm.runAndScore'),
    t('evaluation.benchmarkExperimentForm.hiddenReference'),
    benchmark?.presentation?.evaluator?.displayName ?? benchmark?.evaluatorKey ?? '—',
  ];
  return <form noValidate onSubmit={submit}>
    <ExperimentStepper currentStep={step} availableThrough={step} summaries={summaries} disabled={!!busy || !!saved}
      onNavigate={navigate} />
    <fieldset className="space-y-4 rounded-xl border border-border bg-card px-4 py-3" disabled={!!busy || !!saved}>
      {step === 1 && <section className="space-y-4">
        <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.experimentName')}<Input name="name" required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
        {children}
        {benchmark ? <div className="space-y-1 text-sm">
          <p className="font-medium">{benchmark.displayName}</p>
          <p className="text-foreground-muted">{t('evaluation.benchmarkExperimentForm.officialEvaluator', { evaluatorKey: (benchmark.presentation?.evaluator?.displayName ?? benchmark.evaluatorKey) ?? '' })}</p>
          {benchmark.status !== 'ready' && <p role="alert" className="text-error">{t('evaluation.benchmarkExperimentForm.theDatasetIsNotReady') + ' · WEB_BENCHMARK_DATASET_UNREADY'}</p>}
          {benchmark.presentation?.execution?.notice && <p>{benchmark.presentation.execution.notice}</p>}
        </div> : <p role="alert" className="text-sm text-error">{t('evaluation.benchmarkExperimentForm.theDatasetIsMissingItsBenchmark') + ' · WEB_BENCHMARK_DATASET'}</p>}
      </section>}
      {step === 2 && <section className="space-y-4">
        <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.devicesAndPlatforms')}
          <select className={field} value={targetIndex} onChange={event => selectTarget(Number(event.target.value))} required>
            <option value="-1" disabled>{t('evaluation.benchmarkExperimentForm.selectAnExecutionTarget')}</option>
            {targets?.map((item, index) => <option key={item.clientId + ':' + item.platform} value={index} disabled={!item.ready && !item.canPrepare}>
              {item.name} · {item.platform}{item.hostname ? ' · ' + item.hostname : ''} · {item.ready ? t('evaluation.benchmarkExperimentForm.ready') : item.canPrepare ? t('evaluation.benchmarkExperimentForm.setupRequired') : t('evaluation.benchmarkExperimentForm.unavailable')}
            </option>)}
          </select>
        </label>
        {targetError && <p role="alert" className="text-sm text-error">{targetError}</p>}
        {!targets && !targetError && <p role="status" className="text-sm text-foreground-muted">{t('evaluation.benchmarkExperimentForm.loadingExecutionTargets')}</p>}
        {targets?.flatMap(item => item.unavailableReasons.map(reason =>
          <p key={item.clientId + ':' + item.platform + ':' + reason} className="text-sm text-foreground-muted">{item.name} · {reason}</p>))}
        <Button type="button" size="sm" variant="outline" onClick={() => {
          if (target) refreshSelection.current = target;
          setTargets(undefined); setTargetError(''); refreshTargets(value => value + 1);
        }}>{t('evaluation.benchmarkExperimentForm.refreshExecutionTargets')}</Button>
        {target && <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.agentToRun')}<select className={field} required value={agent}
              onChange={event => selectTarget(targetIndex, event.target.value)}>
              {target.agents.map(value => <option key={value}>{value}</option>)}
            </select></label>
            <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.model')}<select className={field} value={model} onChange={event => {
              setModel(event.target.value); resetPreparation();
            }}>
              <option value="">{t(benchmark?.adapterKey === 'harbor' ? 'evaluation.benchmarkExperimentForm.selectHarborModel' : 'evaluation.benchmarkExperimentForm.useTheDeviceSDefaultModel')}</option>
              {selectedModels.map(value => <option key={value}>{value}</option>)}
            </select></label>
          </div>
          {target.executionProfile && <p className="text-sm text-foreground-muted">{t('evaluation.benchmarkExperimentForm.runConfiguration', { key: target.executionProfile.label ?? target.executionProfile.key })}</p>}
          {runtimes.length > 1 && <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.runtimeParameterTemplate')}
            <select className={field} value={runtime?.runtimeKey} onChange={event => configure(runtimes.find(item => item.runtimeKey === event.target.value))}>
              {runtimes.map(item => <option key={item.runtimeKey} value={item.runtimeKey}>{item.displayName}</option>)}
            </select>
          </label>}
          {runtime && <fieldset className="space-y-3 rounded-md border border-border px-3 py-2">
            <legend className="px-1 text-sm font-medium">{runtime.displayName}</legend>
            {runtime.presets.length > 0 && <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.applyPreset')}
              <select className={field} defaultValue="" onChange={event => {
                const preset = runtime.presets.find(item => item.key === event.target.value);
                if (!preset) { configure(runtime); return; }
                setValues(previous => ({ ...previous, ...preset.values }));
                setRuntimeJson(JSON.stringify(preset.values, null, 2));
                resetPreparation();
              }}>
                <option value="">{t('evaluation.benchmarkExperimentForm.default')}</option>
                {runtime.presets.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
              </select></label>}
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
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.timeoutPerCaseSeconds')}<Input type="number" min={30} max={3600}
              required value={timeoutSeconds} onChange={event => {
                setTimeoutSeconds(Number(event.target.value)); resetPreparation();
              }} /></label>
            <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.concurrency')}<Input type="number" min={1} max={1024}
              required value={concurrency} onChange={event => {
                setConcurrency(Number(event.target.value)); resetPreparation();
              }} /></label>
          </div>
        </>}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('evaluation.benchmarkExperimentForm.casesOfSelected', { length: caseIds.length, caseCount: dataset.caseCount })}</legend>
          <Input aria-label={t('evaluation.benchmarkExperimentForm.filterCases')} placeholder={benchmark?.presentation?.caseTable.searchPlaceholder ?? t('evaluation.benchmarkExperimentForm.filterCases')} value={query}
            onChange={event => setQuery(event.target.value)} />
          <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" disabled={!matched.length} onClick={() => {
              setCaseIds(previous => [...new Set([...previous, ...matched.map(item => item.id)])]); resetPreparation();
            }}>{t('evaluation.benchmarkExperimentForm.selectFilteredCases')}</Button>
            <Button type="button" size="sm" variant="outline" disabled={!caseIds.length} onClick={() => {
              setCaseIds([]); resetPreparation();
            }}>{t('evaluation.benchmarkExperimentForm.clearSelection')}</Button>
          </div>
          <ul className="max-h-64 overflow-auto divide-y divide-border rounded-md border border-border">
            {matched.map(item => <li key={item.id}><label className="flex gap-2 p-2 text-sm">
              <input type="checkbox" checked={caseIds.includes(item.id)} onChange={event => {
                const checked = event.target.checked;
                setCaseIds(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id));
                resetPreparation();
              }} />
              <span className="min-w-0 break-words">{item.externalCaseId ?? item.id} · {item.input.slice(0, 180)}</span>
            </label></li>)}
          </ul>
          {!matched.length && <p className="text-sm text-foreground-muted">{t('evaluation.benchmarkExperimentForm.noMatchingCases')}</p>}
        </fieldset>
        {target?.canPrepare && <Button type="button" variant="outline" onClick={() => void prepare()}
          disabled={benchmark?.status !== 'ready' || !caseIds.length || checking}>{busy === 'preparing' ? t('evaluation.benchmarkExperimentForm.submitting') : t('evaluation.benchmarkExperimentForm.checkAndPrepareEnvironment')}</Button>}
        {preparation && <div aria-live="polite" className="space-y-1 text-sm">
          <p role={preparation.task.state === 'failed' || preparation.task.state === 'needs_action' ? 'alert' : 'status'}>
            {preparation.task.state === 'checking' ? t('evaluation.benchmarkExperimentForm.preparationChecking')
              : preparation.task.state === 'ready' ? t('evaluation.benchmarkExperimentForm.preparationReady')
                : preparation.task.issues.length ? t('evaluation.benchmarkExperimentForm.preparationNeedsAction')
                  : preparation.task.message} · {preparation.task.taskId}
            {(preparation.task.state === 'failed' || preparation.task.state === 'needs_action') && !preparation.task.issues.length && ' · WEB_BENCHMARK_ENVIRONMENT'}
          </p>
          {preparation.task.issues.map(issue => {
            const key = 'evaluation.benchmarkExperimentForm.preparationIssue.' + issue.code;
            const message = t(key);
            return <p key={issue.code} className="text-error">{message === key ? issue.message : message} · {issue.code}</p>;
          })}
        </div>}
        {checking && error && <Button type="button" size="sm" variant="outline"
          onClick={() => { setError(''); refreshPreparation(value => value + 1); }}>{t('evaluation.benchmarkExperimentForm.refreshSetupProgress')}</Button>}
      </section>}
      {step === 3 && <section className="space-y-4">
        <h2 className="text-sm font-semibold">{benchmark?.presentation?.referencePanel?.title || t('evaluation.benchmarkExperimentForm.confirmContract')}</h2>
        {benchmark?.presentation?.referencePanel?.description && <p className="text-sm text-foreground-muted">{benchmark.presentation.referencePanel.description}</p>}
        <div className="rounded-md border border-border bg-background-secondary px-3 py-2 text-sm text-foreground-muted">
          {t('evaluation.benchmarkExperimentForm.hiddenReferenceDescription')}
        </div>
        <div className="max-h-96 overflow-auto rounded-md border border-border">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-background-secondary text-foreground-muted"><tr>
              <th scope="col" className="px-3 py-2">Case</th>
              <th scope="col" className="px-3 py-2">{t('evaluation.experimentCaseDetail.input')}</th>
              <th scope="col" className="px-3 py-2">{t('evaluation.benchmarkExperimentForm.referenceContract')}</th>
            </tr></thead>
            <tbody className="divide-y divide-border">
              {dataset.cases.filter(item => caseIds.includes(item.id)).map(item => <tr key={item.id}>
                <td className="px-3 py-2">{item.externalCaseId ?? item.id}</td>
                <td className="max-w-xl break-words px-3 py-2">{item.input}</td>
                <td className="min-w-36 px-3 py-2"><span className="rounded bg-success-subtle px-2 py-1 text-xs text-success">{t('evaluation.benchmarkExperimentForm.hiddenReference')}</span></td>
              </tr>)}
            </tbody>
          </table>
        </div>
      </section>}
      {step === 4 && <section className="space-y-4">
        <div className="grid gap-3 rounded-md border border-border bg-background-secondary p-3 text-sm md:grid-cols-2">
          <p className="break-words font-semibold">{name}</p>
          <p>{dataset.name} · v{dataset.revision}</p>
          <p>{target?.name} · {agent}{model && ' · ' + model}</p>
          <p>{t('evaluation.benchmarkExperimentForm.casesOfSelected', { length: caseIds.length, caseCount: dataset.caseCount })}</p>
        </div>
        {benchmark && <div className="space-y-1 rounded-md border border-border p-3 text-sm">
          <p className="font-semibold">{t('evaluation.benchmarkExperimentForm.officialEvaluator', { evaluatorKey: benchmark.presentation?.evaluator?.displayName ?? benchmark.evaluatorKey })}</p>
          {benchmark.presentation?.evaluator?.description && <p className="text-foreground-muted">{benchmark.presentation.evaluator.description}</p>}
        </div>}
        {benchmark?.supportsAdditionalEvaluators && <details className="space-y-2 rounded-md border border-border p-3 text-sm">
          <summary className="cursor-pointer font-medium">{t('evaluation.benchmarkExperimentForm.additionalEvaluators')}</summary>
          {evaluatorOptions.map(item => <label key={item.key + '@' + item.version} className="flex items-center gap-2">
            <input type="checkbox" checked={additionalEvaluators.some(ref => ref.key === item.key && ref.version === item.version)}
              onChange={event => {
                const checked = event.target.checked;
                setAdditionalEvaluators(previous => checked ? [...previous, { key: item.key, version: item.version }]
                  : previous.filter(ref => ref.key !== item.key || ref.version !== item.version));
              }} />
            {item.name} · {item.version}
          </label>)}
          {customOptions === undefined && <p role="status" className="text-foreground-muted">{t('evaluation.benchmarkExperimentForm.loadingCustomEvaluators')}</p>}
          {customError && <p role="alert" className="text-error">{customError}</p>}
          {customOptions && !evaluatorOptions.length && !customError &&
            <p className="text-foreground-muted">{t('evaluation.benchmarkExperimentForm.noAdditionalEvaluatorsAreAvailable')}</p>}
        </details>}
      </section>}
      {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
      {draftId && error && <Link className="text-sm text-primary hover:underline" href={`/experiments/${encodeURIComponent(draftId)}`}>{t('evaluation.experimentList.openDraft')}</Link>}
      <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-border pt-3">
        {step > 1 && <Button type="button" size="sm" variant="outline" onClick={() => navigate(step - 1)}>
          ← {t('evaluation.experimentWizard.previous')}
        </Button>}
        {step < 4 ? <Button type="button" size="sm" onClick={nextStep} disabled={benchmark?.status !== 'ready' || (step === 2 && checking)}>
          {step === 2 && (checking || busy === 'preparing')
            ? t('evaluation.benchmarkExperimentForm.checkingEnvironment')
            : t('evaluation.experimentWizard.advance', { step: t('evaluation.experimentWizard.' + experimentSteps[step]) }) + ' →'}
        </Button> : <Button type="submit" size="sm" disabled={benchmark?.status !== 'ready' || !target || !!saved}>
          {busy === 'creating' ? t('evaluation.benchmarkExperimentForm.creating') : t('evaluation.experimentWorkspace.startExperiment')}
        </Button>}
      </div>
    </fieldset>
    {saved && <Link className="text-sm text-primary hover:underline" href={'/experiments/' + encodeURIComponent(saved)}>{t('evaluation.benchmarkExperimentForm.openAndStartTheExperiment')}</Link>}
  </form>;
}

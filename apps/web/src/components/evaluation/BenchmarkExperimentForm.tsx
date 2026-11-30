'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { benchmarkColumnText, buildBenchmarkPlan, createBenchmarkClient, sameBenchmarkPreparation } from '@/lib/api/benchmark';
import type { BenchmarkAgentOptions, BenchmarkRuntimeDefinition, BenchmarkRuntimeParameter, BenchmarkSelection, BenchmarkTarget, EnvironmentTask } from '@/lib/api/benchmark';
import { createEvaluationClient } from '@/lib/api/evaluation';
import type { DatasetVersion, EvaluatorDescriptor, EvaluatorRef } from '@/lib/api/evaluation';
import { errorMessage } from '@/lib/api/observation';
import { useI18n } from '@/i18n/provider';

const benchmarkApi = createBenchmarkClient();
const experiments = createEvaluationClient();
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

export function BenchmarkExperimentForm({ projectId, dataset, evaluators, children }: {
  projectId: string;
  dataset: DatasetVersion;
  evaluators: EvaluatorDescriptor[];
  children: ReactNode;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [targets, setTargets] = useState<BenchmarkTarget[]>();
  const [targetIndex, setTargetIndex] = useState(-1);
  const [agent, setAgent] = useState('');
  const [model, setModel] = useState('');
  const [runtimeKey, setRuntimeKey] = useState('');
  const [values, setValues] = useState<BenchmarkAgentOptions['values']>({});
  const [runtimeJson, setRuntimeJson] = useState('{}');
  const [timeoutSeconds, setTimeoutSeconds] = useState(900);
  const [concurrency, setConcurrency] = useState(1);
  const [additionalEvaluators, setAdditionalEvaluators] = useState<EvaluatorRef[]>([]);
  const [preparationRefresh, refreshPreparation] = useState(0);
  const [query, setQuery] = useState('');
  const [caseIds, setCaseIds] = useState<string[]>([]);
  const [preparation, setPreparation] = useState<{ selection: BenchmarkSelection; task: EnvironmentTask }>();
  const [saved, setSaved] = useState<string>();
  const [error, setError] = useState('');
  const [targetError, setTargetError] = useState('');
  const [revision, refreshTargets] = useState(0);
  const [busy, setBusy] = useState<'preparing' | 'creating'>();
  const pending = useRef<AbortController>(undefined);
  const preparationRequest = useRef<{ content: string; key: string }>(undefined);
  const request = useRef<{ content: string; key: string }>(undefined);
  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    const active = new AbortController();
    const { id, revision, digest } = dataset;
    benchmarkApi.targets(projectId, { id, revision, digest }, active.signal).then(value => {
      if (!active.signal.aborted) setTargets(value.items);
    }).catch(failure => { if (!active.signal.aborted) setTargetError(errorMessage(failure)); });
    return () => active.abort();
  }, [projectId, dataset, revision]);

  const taskId = preparation?.task.taskId;
  const checking = preparation?.task.state === 'checking' || preparation?.task.state === 'preparing';
  useEffect(() => {
    if (!taskId || !checking) return;
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check(id: string) {
      try {
        const task = await benchmarkApi.preparation(projectId, id, active.signal);
        if (active.signal.aborted) return;
        setError('');
        setPreparation(previous => previous?.task.taskId === id ? { ...previous, task } : previous);
        if (task.state === 'checking' || task.state === 'preparing') {
          timer = setTimeout(() => void check(id), 1500);
        }
      } catch (failure) {
        if (!active.signal.aborted) setError(errorMessage(failure));
      }
    }
    timer = setTimeout(() => void check(taskId), 1500);
    return () => { active.abort(); clearTimeout(timer); };
  }, [projectId, taskId, checking, preparationRefresh]);

  const target = targets?.[targetIndex];
  const runtimes = target && agent
    ? target.parameterDefinitions.filter(item => item.targets.some(value => value.platform === target.platform && value.agent === agent))
    : [];
  const runtime = runtimes.find(item => item.runtimeKey === runtimeKey) ?? runtimes[0];
  const benchmark = dataset.benchmark;
  const searchPaths = benchmark?.presentation?.caseTable.searchPaths.length
    ? benchmark.presentation.caseTable.searchPaths : ['externalCaseId', 'input'];
  const matched = dataset.cases.filter(item => !query.trim() ||
    searchPaths.some(path => benchmarkColumnText(item, path).toLowerCase().includes(query.trim().toLowerCase())));

  function configure(definition?: BenchmarkRuntimeDefinition) {
    setRuntimeKey(definition?.runtimeKey ?? '');
    setValues(Object.fromEntries((definition?.parameters ?? []).flatMap(parameter =>
      parameter.default === undefined ? [] : [[parameter.key, parameter.default]])));
    setRuntimeJson(JSON.stringify(definition?.configuration?.defaults ?? {}, null, 2));
    setPreparation(undefined);
  }

  function selectTarget(index: number, chosenAgent?: string) {
    const next = targets?.[index];
    const nextAgent = chosenAgent ?? next?.agents[0] ?? '';
    setTargetIndex(index);
    setAgent(nextAgent);
    setModel('');
    configure(next?.parameterDefinitions.find(item =>
      item.targets.some(value => value.platform === next.platform && value.agent === nextAgent)));
  }

  function selection(): BenchmarkSelection {
    if (!target || !benchmark) throw new Error(t('evaluation.benchmarkExperimentForm.noExecutionTargetsAreAvailableFor') + ' · WEB_BENCHMARK_TARGET');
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
      }
    } catch (failure) {
      if (!active.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!active.signal.aborted) setBusy(undefined);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || benchmark?.status !== 'ready' || !target) return;
    const name = String(new FormData(event.currentTarget).get('name') ?? '').trim();
    if (!name) { setError(t('evaluation.benchmarkExperimentForm.enterAnExperimentName') + ' · WEB_BENCHMARK_NAME'); return; }
    setError('');
    const active = new AbortController();
    pending.current = active;
    setBusy('creating');
    try {
      const selected = selection();
      const ready = preparation?.task.state === 'ready' && sameBenchmarkPreparation(preparation.selection, selected);
      if (!target.ready && !ready) {
        throw new Error(t('evaluation.benchmarkExperimentForm.prepareTheEnvironmentForTheSelected') + ' · WEB_BENCHMARK_ENVIRONMENT');
      }
      const plan = buildBenchmarkPlan(
        { id: dataset.id, revision: dataset.revision, digest: dataset.digest },
        benchmark.adapterKey, benchmark.evaluatorKey, selected, ready ? preparation.task : undefined,
      );
      const draft = { name, plan: { ...plan, ...(additionalEvaluators.length && { additionalEvaluators }) } };
      const content = JSON.stringify(draft);
      if (request.current?.content !== content) request.current = { content, key: crypto.randomUUID() };
      const created = await experiments.createExperiment(projectId, draft, request.current.key, active.signal);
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

  return <form className="max-w-4xl space-y-4 rounded-lg border border-border bg-background p-5" onSubmit={submit}>
    <fieldset className="space-y-4" disabled={!!busy || !!saved}>
      {children}
      <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.experimentName')}<Input name="name" required maxLength={100} /></label>
      {benchmark ? <div className="space-y-1 text-sm">
        <p className="font-medium">{benchmark.displayName}</p>
        <p className="text-foreground-muted">{t('evaluation.benchmarkExperimentForm.officialEvaluator', { evaluatorKey: (benchmark.presentation?.evaluator?.displayName ?? benchmark.evaluatorKey) ?? '' })}</p>
        {benchmark.status !== 'ready' && <p role="alert" className="text-error">{t('evaluation.benchmarkExperimentForm.theDatasetIsNotReady') + ' · WEB_BENCHMARK_DATASET_UNREADY'}</p>}
        {benchmark.presentation?.execution?.notice && <p>{benchmark.presentation.execution.notice}</p>}
      </div> : <p role="alert" className="text-sm text-error">{t('evaluation.benchmarkExperimentForm.theDatasetIsMissingItsBenchmark') + ' · WEB_BENCHMARK_DATASET'}</p>}
      {benchmark && <details className="space-y-2 rounded-md border border-border p-3 text-sm">
        <summary className="cursor-pointer font-medium">{t('evaluation.benchmarkExperimentForm.additionalEvaluators')}</summary>
        {evaluators.filter(item => !item.key.startsWith('benchmark:') && item.key !== benchmark.evaluatorKey &&
          !item.required.includes('reference')).map(item => <label key={item.key + '@' + item.version} className="flex items-center gap-2">
          <input type="checkbox" checked={additionalEvaluators.some(ref => ref.key === item.key && ref.version === item.version)}
            onChange={event => {
              const checked = event.target.checked;
              setAdditionalEvaluators(previous => checked ? [...previous, { key: item.key, version: item.version }]
                : previous.filter(ref => ref.key !== item.key || ref.version !== item.version));
            }} />
          {item.key} · {item.version}
        </label>)}
        {!evaluators.some(item => !item.key.startsWith('benchmark:') && item.key !== benchmark.evaluatorKey &&
          !item.required.includes('reference')) && <p className="text-foreground-muted">{t('evaluation.benchmarkExperimentForm.noAdditionalEvaluatorsAreAvailable')}</p>}
      </details>}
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
        selectTarget(-1); setTargets(undefined); setTargetError(''); refreshTargets(value => value + 1);
      }}>{t('evaluation.benchmarkExperimentForm.refreshExecutionTargets')}</Button>
      {target && <>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.agentToRun')}<select className={field} required value={agent}
            onChange={event => selectTarget(targetIndex, event.target.value)}>
            {target.agents.map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.model')}<select className={field} value={model} onChange={event => {
            setModel(event.target.value); setPreparation(undefined);
          }}>
            <option value="">{t('evaluation.benchmarkExperimentForm.useTheDeviceSDefaultModel')}</option>
            {target.models.map(value => <option key={value}>{value}</option>)}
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
              setPreparation(undefined);
            }}>
              <option value="">{t('evaluation.benchmarkExperimentForm.default')}</option>
              {runtime.presets.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
            </select></label>}
          {runtime.configuration ? <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.runtimeParametersJson')}
            <textarea className={field + ' font-mono'} value={runtimeJson} rows={6}
              onChange={event => { setRuntimeJson(event.target.value); setPreparation(undefined); }} required />
          </label> : runtime.parameters.map(parameter => <RuntimeParameter key={parameter.key} definition={parameter}
            value={values[parameter.key]} onChange={value => {
              setValues(previous => {
                const next = { ...previous };
                if (value === undefined) { delete next[parameter.key]; return next; }
                return { ...next, [parameter.key]: value };
              });
              setPreparation(undefined);
            }} />)}
        </fieldset>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.timeoutPerCaseSeconds')}<Input type="number" min={30} max={3600}
            required value={timeoutSeconds} onChange={event => {
              setTimeoutSeconds(Number(event.target.value)); setPreparation(undefined);
            }} /></label>
          <label className="block space-y-1 text-sm">{t('evaluation.benchmarkExperimentForm.concurrency')}<Input type="number" min={1} max={1024}
            required value={concurrency} onChange={event => {
              setConcurrency(Number(event.target.value)); setPreparation(undefined);
            }} /></label>
        </div>
      </>}
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">{t('evaluation.benchmarkExperimentForm.casesOfSelected', { length: caseIds.length, caseCount: dataset.caseCount })}</legend>
        <Input aria-label={t('evaluation.benchmarkExperimentForm.filterCases')} placeholder={benchmark?.presentation?.caseTable.searchPlaceholder ?? t('evaluation.benchmarkExperimentForm.filterCases')} value={query}
          onChange={event => setQuery(event.target.value)} />
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" disabled={!matched.length} onClick={() => {
            setCaseIds(previous => [...new Set([...previous, ...matched.map(item => item.id)])]); setPreparation(undefined);
          }}>{t('evaluation.benchmarkExperimentForm.selectFilteredCases')}</Button>
          <Button type="button" size="sm" variant="outline" disabled={!caseIds.length} onClick={() => {
            setCaseIds([]); setPreparation(undefined);
          }}>{t('evaluation.benchmarkExperimentForm.clearSelection')}</Button>
        </div>
        <ul className="max-h-64 overflow-auto divide-y divide-border rounded-md border border-border">
          {matched.map(item => <li key={item.id}><label className="flex gap-2 p-2 text-sm">
            <input type="checkbox" checked={caseIds.includes(item.id)} onChange={event => {
              const checked = event.target.checked;
              setCaseIds(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id));
              setPreparation(undefined);
            }} />
            <span className="min-w-0 break-words">{item.externalCaseId ?? item.id} · {item.input.slice(0, 180)}</span>
          </label></li>)}
        </ul>
        {!matched.length && <p className="text-sm text-foreground-muted">{t('evaluation.benchmarkExperimentForm.noMatchingCases')}</p>}
      </fieldset>
      {target?.canPrepare && <Button type="button" variant="outline" onClick={() => void prepare()}
        disabled={benchmark?.status !== 'ready' || !caseIds.length || checking}>{busy === 'preparing' ? t('evaluation.benchmarkExperimentForm.submitting') : t('evaluation.benchmarkExperimentForm.checkAndPrepareEnvironment')}</Button>}
      {preparation && <div aria-live="polite" className="space-y-1 text-sm">
        <p>{preparation.task.message} · {preparation.task.taskId}</p>
        {preparation.task.issues.map(issue => <p key={issue.code} className="text-error">{issue.message} · {issue.code}</p>)}
      </div>}
      {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
      {checking && error && <Button type="button" size="sm" variant="outline"
        onClick={() => { setError(''); refreshPreparation(value => value + 1); }}>{t('evaluation.benchmarkExperimentForm.refreshSetupProgress')}</Button>}
      <Button type="submit" disabled={benchmark?.status !== 'ready' || !target || !agent || !caseIds.length || checking ||
        (!target.ready && preparation?.task.state !== 'ready')}>
        {busy === 'creating' ? t('evaluation.benchmarkExperimentForm.creating') : t('evaluation.benchmarkExperimentForm.createBenchmarkExperiment')}
      </Button>
    </fieldset>
    {saved && <Link className="text-sm text-primary hover:underline" href={'/experiments/' + encodeURIComponent(saved)}>{t('evaluation.benchmarkExperimentForm.openAndStartTheExperiment')}</Link>}
  </form>;
}

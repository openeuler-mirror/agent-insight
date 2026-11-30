'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { GrayscaleTaskDetails } from '@/components/evaluation/GrayscaleEvaluation';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/evaluation/InsightReadState';
import { useEvaluationMutation } from '@/components/evaluation/useEvaluationMutation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createEvaluationClient, type EvaluatorRef, type ExperimentEvidence } from '@/lib/api/evaluation';
import { createExperimentManagementApi, type ExperimentCaseRow } from '@/lib/api/experiment-management';
import { createModelConfigClient } from '@/lib/api/model-config';
import { createSpecializedEvaluationApi } from '@/lib/api/specialized-evaluation';
import { createWorkbenchEvaluationApi, type CreatedWorkbenchExperiment, type WorkbenchAsset, type WorkbenchDataset,
  type WorkbenchExperimentCatalog, type WorkbenchExperimentDraft, type WorkbenchPreset, type WorkbenchTraceInput } from '@/lib/api/workbench-evaluation';

import { readWorkbenchEvaluatorConfiguration, readWorkbenchRuntimeOptions } from '@/lib/api/workbench-run-options';
import { errorMessage } from '@/lib/api/observation';
import { WorkbenchAgentOptions, WorkbenchEvaluatorOptions } from './WorkbenchRunOptions';
import { WorkbenchTraceSetup } from './WorkbenchTraceSetup';

const api = createWorkbenchEvaluationApi();
const evaluation = createEvaluationClient();
const specialized = createSpecializedEvaluationApi();
const models = createModelConfigClient();
const management = createExperimentManagementApi();
const presets = (t: Translate): Record<WorkbenchPreset | 'retest', string> => ({ trigger: t('skillWorkbench.workbenchExperiments.triggerAnalysis'), 'use-case': t('skillWorkbench.workbenchExperiments.caseEvaluation'), 'skill-ab': t('skillWorkbench.workbenchExperiments.skillABComparison'), retest: t('optimization.skillCandidateRecords.retest') });
const statuses = (t: Translate) => (new Map([['pending', t('skillWorkbench.workbenchExperiments.notStarted')], ['queued', t('skillWorkbench.skillWorkbench.waiting')], ['running', t('nav.statusRunning')], ['completed', t('tracePage.statusSuccess')],
  ['failed', t('tracePage.statusFailed')], ['cancelled', t('platform.modelConfiguration.cancelled')], ['draft', t('skillWorkbench.workbenchExperiments.notStarted')]]));
const selectClass = `${insightSelectClass} w-full`;

function WorkbenchComparisonDetails({ projectId, id }: { projectId: string; id: string }) {
  const { t } = useI18n();
  const mutation = useEvaluationMutation();
  const [refresh, setRefresh] = useState(0);
  const [previous, setPrevious] = useState<Awaited<ReturnType<typeof management.listCases>>>();
  const read = useCallback((signal: AbortSignal) => management.listCases(projectId, id, {}, signal), [projectId, id, refresh]);
  const result = useInsightRead(read);
  useEffect(() => {
    if (!result?.data) return;
    setPrevious(result.data);
    if (!result.data.cases.some(item => item.state === 'queued' || item.state === 'running')) return;
    const timer = window.setTimeout(() => setRefresh(value => value + 1), 1500);
    return () => window.clearTimeout(timer);
  }, [result]);
  const report = result?.data ?? previous;
  const active = report?.cases.some(item => item.state === 'queued' || item.state === 'running');
  const cases = new Map<string, ExperimentCaseRow[]>();
  for (const item of report?.cases ?? []) {
    if (!item.comparisonCaseId) continue;
    const groups = cases.get(item.comparisonCaseId) ?? [];
    groups.push(item);
    cases.set(item.comparisonCaseId, groups);
  }
  return <div className="space-y-3">
    {(!report || Boolean(result?.error)) && <InsightReadState state={result} loading={t('evaluation.grayscaleEvaluation.loadingABTasks')} />}
    {mutation.error && <p role="alert" className="break-words text-error">{mutation.error}</p>}
    {[...cases].map(([caseId, groups]) => <section key={caseId} className="space-y-2">
      <p className="font-medium break-words">{groups[0].input}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {groups.map(item => <div key={item.id} className="space-y-1 rounded-md border border-border p-2">
          <p>{t(item.comparisonSide === 'a' ? 'evaluation.grayscaleEvaluation.aControl' : 'evaluation.grayscaleEvaluation.bTreatment')} · v{item.comparisonVersion}</p>
          <p>{statuses(t).get(item.state) ?? item.state}</p>
          {item.actualOutput && <p className="whitespace-pre-wrap break-words">{item.actualOutput}</p>}
          {report?.results.filter(score => score.caseId === item.id).map(score => <p key={score.id} className="break-words">
            {score.evaluator.key} · {score.status === 'scored' ? `${score.score} / ${score.maximum}` : score.reason}
          </p>)}
          {(item.state === 'completed' || item.state === 'failed') && <Button type="button" size="sm" variant="outline"
            disabled={active || mutation.busy} onClick={() => void mutation.run(item.id, async (signal, key) => {
              await management.retryCase(projectId, id, item.id, key, signal);
              if (!signal.aborted) setRefresh(value => value + 1);
            })}>{t('evaluation.grayscaleEvaluation.rerun')}</Button>}
        </div>)}
      </div>
    </section>)}
  </div>;
}

function WorkbenchExperimentSetup({ projectId, name, version, sessionId, catalog, seed, onChanged, onCreated }: WorkbenchAsset & {
  projectId: string;
  catalog: WorkbenchExperimentCatalog;
  seed?: WorkbenchExperimentDraft;
  onChanged: () => void;
  onCreated: (experiment: CreatedWorkbenchExperiment) => void;
}) {
  const { t } = useI18n();
  const save = useEvaluationMutation();
  const start = useEvaluationMutation();
  const draftTrigger = useEvaluationMutation();
  const datasetSeed = seed && 'dataset' in seed ? seed.dataset : undefined;
  const evidenceSeed = seed && 'evidence' in seed ? seed.evidence : undefined;
  const traceSeed = seed && 'traces' in seed ? seed.traces : evidenceSeed?.map(item => ({ traceId: item.traceId, revision: item.revision }));
  const executionSeed = seed && 'executionTarget' in seed ? seed : undefined;
  const [preset, setPreset] = useState<WorkbenchPreset>(seed?.preset ?? 'use-case');
  const [source, setSource] = useState<'existing' | 'generate'>(seed?.traceSource ?? 'generate');
  const [datasetId, setDatasetId] = useState(datasetSeed?.id ?? '');
  const [generated, setGenerated] = useState<WorkbenchDataset>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [included, setIncluded] = useState(() => seed && 'caseIds' in seed ? seed.caseIds : undefined);
  const [refs, setRefs] = useState<EvaluatorRef[]>(seed?.evaluators ?? []);
  const [traces, setTraces] = useState<WorkbenchTraceInput[]>(traceSeed ?? []);
  const [mappings, setMappings] = useState<ReadonlyMap<string, ExperimentEvidence>>(() =>
    new Map(evidenceSeed?.map(item => [item.caseId, item])));
  const [destination, setDestination] = useState(executionSeed?.executionTarget ?? '');
  const [compareVersion, setCompareVersion] = useState(seed?.compareVersion?.toString() ?? '');
  const [aEnabled, setAEnabled] = useState(seed?.versionAEnabled ?? true);
  const [bEnabled, setBEnabled] = useState(seed?.versionBEnabled ?? true);
  const [modelConfigId, setModelConfigId] = useState('');
  const [watchMode, setWatchMode] = useState(Boolean(seed && 'watchMode' in seed && seed.watchMode));
  const [created, setCreated] = useState<CreatedWorkbenchExperiment>();
  const [problem, setProblem] = useState('');
  const datasets = generated ? [generated, ...catalog.datasets.filter(ref => ref.id !== generated.id)] : catalog.datasets;
  const datasetOption = datasets.find(ref => ref.id === datasetId);
  const datasetRevision = included && datasetSeed?.id === datasetId ? datasetSeed.revision : datasetOption?.revision;
  const datasetDigest = included && datasetSeed?.id === datasetId ? datasetSeed.digest : datasetOption?.digest;
  const targets = catalog.executionTargets.filter(target => target.supportsSkillSnapshot && (preset !== 'trigger' || target.supportsTriggerRouting));
  const target = targets.find(item => item.key === destination);
  const evaluatorOptions = catalog.evaluators.filter(item => item.eligiblePresets.includes(preset));
  const chosenEvaluators = evaluatorOptions.filter(item => refs.some(ref => ref.key === item.key && ref.version === item.version));
  const evaluatorOptionsSupported = catalog.evaluatorOptionsSupported !== false;
  const runtimeDefinitions = target?.parameterDefinitions ?? [];
  const maxTimeout = target?.maxTimeoutSeconds ?? 3600;
  const maxConcurrency = target?.maxConcurrency;
  const readDataset = useCallback(async (signal: AbortSignal) => {
    const value = await evaluation.get(projectId, datasetId, datasetRevision, signal);
    if (value.id !== datasetId || value.revision !== datasetRevision || value.digest !== datasetDigest) {
      throw new Error(t('skillWorkbench.workbenchExperiments.theEvaluationDatasetVersionChangedRefreshAndSelect'));
    }
    return value;
  }, [projectId, datasetId, datasetRevision, datasetDigest]);
  const datasetResult = useInsightRead(readDataset, Boolean(datasetId && datasetRevision && datasetDigest));
  const readModels = useCallback((signal: AbortSignal) => models.getSettings(projectId, signal), [projectId]);
  const modelSettings = useInsightRead(readModels, preset === 'trigger');
  function selected(id: string) {
    return included ? included.includes(id) : !excluded.includes(id);
  }
  const cases = datasetResult?.data?.cases.filter(item => selected(item.id)) ?? [];
  const abExisting = preset === 'skill-ab' && source === 'existing';
  const needsTarget = source === 'generate' || abExisting;
  const acceptsDataset = !abExisting;
  const caseCount = abExisting || !datasetId ? traces.length : cases.length;
  const disabled = save.busy || start.busy || draftTrigger.busy;
  function chooseDataset(id: string) {
    setDatasetId(id);
    setExcluded([]);
    setIncluded(undefined);
    setMappings(new Map());
    setTraces([]);
    setProblem('');
  }
  function startCreated(next: CreatedWorkbenchExperiment) {
    void start.run(next.experiment.id, async (signal, key) => {
      if (next.grayscaleTaskId) {
        await specialized.submitGrayscaleTask(projectId, next.grayscaleTaskId, {
          action: 'start', caseIds: next.selectedCaseIds,
        }, key, signal);
      } else {
        await evaluation.startExperiment(projectId, next.experiment.id, key, signal);
      }
      if (signal.aborted) return;
      setCreated(undefined);
      onCreated(next);
    });
  }

  return <form className="space-y-3 rounded-md border border-border p-4" onSubmit={event => {
    event.preventDefault();
    if (!caseCount || created) return;
    setProblem('');
    const data = new FormData(event.currentTarget);
    const model = String(data.get('model') ?? '').trim();
    if (preset === 'trigger') {
      const labels = datasetResult?.data?.cases.map(item => item.values.should_trigger) ?? [];
      if (!labels.includes(true) || !labels.includes(false) || labels.some(label => typeof label !== 'boolean')) {
        setProblem(t('skillWorkbench.workbenchExperiments.theTriggerDatasetMustContainBothShouldTrigger'));
        return;
      }
    }
    if (preset === 'skill-ab' && (!aEnabled && !bEnabled || aEnabled && bEnabled && Number(compareVersion) === version)) {
      setProblem(t('skillWorkbench.workbenchExperiments.atLeastOneGroupMustUseASkill'));
      return;
    }
    const caseIds = (datasetId && acceptsDataset ? cases.map(item => item.id) : traces.map(item => item.traceId));
    const datasetRef = datasetId && datasetRevision && datasetDigest ? { id: datasetId, revision: datasetRevision, digest: datasetDigest } : undefined;
    let advanced;
    try {
      advanced = {
        ...(evaluatorOptionsSupported && readWorkbenchEvaluatorConfiguration(data, chosenEvaluators.map(item => item.key),
          chosenEvaluators.filter(item => item.executionDefaults).map(item => item.key))),
        agentOptions: needsTarget ? readWorkbenchRuntimeOptions(data, runtimeDefinitions) : undefined,
      };
    } catch (failure) {
      setProblem(errorMessage(failure));
      return;
    }
    const { agentOptions, ...evaluatorConfiguration } = advanced;
    const base = {
      ...evaluatorConfiguration,
      name: String(data.get('name') ?? '').trim() || undefined, evaluators: refs.length ? refs : undefined,
      ...(preset === 'skill-ab' ? { ...(bEnabled ? { compareVersion: Number(compareVersion) } : {}), versionAEnabled: aEnabled, versionBEnabled: bEnabled } : {}),
    };
    const execution = {
      executionTarget: destination, model: model || undefined, agentOptions,
      agentTimeoutSeconds: Number(data.get('timeout')), executionConcurrency: Number(data.get('concurrency')),
    };
    if (needsTarget && (!target || preset === 'trigger' && !model)) return;
    let input: WorkbenchExperimentDraft;
    if (source === 'generate' && datasetRef) {
      input = { ...base, preset, traceSource: source, ...execution, dataset: datasetRef, caseIds };
    } else if (source === 'existing' && preset === 'skill-ab') {
      input = { ...base, preset, traceSource: source, ...execution, traces };
    } else if (source === 'existing' && preset === 'use-case') {
      const evidence = caseIds.flatMap(id => mappings.get(id) ?? []);
      if (evidence.length !== caseIds.length) {
        setProblem(t('skillWorkbench.workbenchExperiments.selectATraceAndOutputSpanForEvery'));
        return;
      }
      input = { ...base, preset, traceSource: source, evidence, watchMode, ...(datasetRef ? { dataset: datasetRef, caseIds } : {}) };
    } else {
      return;
    }
    void save.run(JSON.stringify(input), async (signal, key) => {
      const next = await api.createExperiment(projectId, { name, version, sessionId }, input, key, signal);
      if (signal.aborted) return;
      setCreated(next);
      startCreated(next);
    });
  }}>
    <fieldset className="space-y-3" disabled={disabled || Boolean(created)}>
      <legend className="font-medium">{t('skillWorkbench.workbenchExperiments.newSkillExperiment')}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.experimentName')}<Input name="name" maxLength={120} defaultValue={seed?.name} placeholder={t('skillWorkbench.workbenchExperiments.leaveBlankToGenerateAName')} /></label>
        <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.experimentType')}<select className={selectClass} value={preset} onChange={event => {
            const value = event.target.value as WorkbenchPreset;
            setPreset(value);
            chooseDataset('');
            setRefs([]);
            setDestination('');
            if (value === 'trigger') setSource('generate');
          }}>
            <option value="use-case">{presets(t)['use-case']}</option>
            <option value="trigger">{presets(t).trigger}</option>
            <option value="skill-ab">{presets(t)['skill-ab']}</option>
          </select>
        </label>
        {acceptsDataset && <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.evaluationDataset')}<select className={selectClass} required={source === 'generate'} value={datasetId} onChange={event => chooseDataset(event.target.value)}>
            <option value="">{source === 'existing' ? t('skillWorkbench.workbenchExperiments.selectTracesDirectly') : t('skillWorkbench.workbenchExperiments.selectEvaluationDataset')}</option>
            {datasets.filter(item => item.eligiblePresets.includes(preset)).map(item => <option key={item.id} value={item.id}>
              {item.name} · {item.caseCount}{' ' + t('skillWorkbench.workbenchExperiments.cases')}</option>)}
            {datasetId && datasetRevision && !datasetOption && <option value={datasetId}>{t('skillWorkbench.workbenchExperiments.originalExperimentDataset') + ' '}{datasetId}</option>}
          </select>
        </label>}
        <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.traceSource')}<select className={selectClass} value={source} onChange={event => {
            setSource(event.target.value as typeof source);
            chooseDataset('');
          }}>
            <option value="generate">{t('skillWorkbench.workbenchExperiments.generateByRunningAnAgent')}</option>
            {preset !== 'trigger' && <option value="existing">{t('skillWorkbench.workbenchExperiments.useExistingTraces')}</option>}
          </select>
        </label>
      </div>
      {preset === 'trigger' && <div className="space-y-2 rounded-md border border-border p-3 text-sm">
        <InsightReadState state={modelSettings} loading={t('skillWorkbench.workbenchExperiments.loadingModelSettings')} />
        <label className="block space-y-1">{t('skillWorkbench.workbenchExperiments.modelForGeneratingTriggerCases')}<select className={selectClass} value={modelConfigId} onChange={event => setModelConfigId(event.target.value)}>
            <option value="">{t('skillWorkbench.workbenchExperiments.currentProjectModel')}</option>
            {modelSettings?.data?.configs.map(config => <option value={config.id} key={config.id}>{config.name} · {config.model}</option>)}
          </select>
        </label>
        <Button type="button" size="sm" variant="outline" onClick={() => void draftTrigger.run(modelConfigId, async (signal, key) => {
          const next = await api.generateTriggerDataset(projectId, name, modelConfigId || undefined, key, signal);
          if (signal.aborted) return;
          setGenerated(next);
          chooseDataset(next.id);
        })}>{t('skillWorkbench.workbenchExperiments.generateTriggerDataset')}</Button>
      </div>}
      {acceptsDataset && datasetId && <div className="space-y-2">
        <Link href={`/dataset/${encodeURIComponent(datasetId)}`} className="text-sm text-primary hover:underline">{t('skillWorkbench.workbenchExperiments.viewOrEditTheDataset')}</Link>
        <InsightReadState state={datasetResult} loading={t('skillWorkbench.workbenchExperiments.loadingEvaluationCases')} />
        {datasetResult?.data && <>
          <p className="text-sm font-medium" aria-live="polite">{t('skillWorkbench.workbenchExperiments.evaluationCasesSelected') + ' '}{cases.length}{' ' + t('skillWorkbench.workbenchExperiments.items')}</p>
          <ul className="max-h-60 space-y-1 overflow-auto rounded-md border border-border p-3">
            {datasetResult.data.cases.map(item => <li key={item.id} className="text-sm">
              <label className="flex gap-2">
                <input type="checkbox" checked={selected(item.id)} onChange={event => {
                  const checked = event.target.checked;
                  if (included) setIncluded(current => checked ? [...current ?? [], item.id] : current?.filter(id => id !== item.id));
                  else setExcluded(current => checked ? current.filter(id => id !== item.id) : [...current, item.id]);
                  if (!checked) setMappings(value => { const next = new Map(value); next.delete(item.id); return next; });
                }} />
                <span className="break-words">{item.input || item.id}{preset === 'trigger' && typeof item.values.should_trigger === 'boolean' &&
                  <span className="ml-2 text-foreground-muted">{item.values.should_trigger ? t('skillWorkbench.workbenchExperiments.shouldTrigger') : t('skillWorkbench.workbenchExperiments.shouldNotTrigger')}</span>}</span>
              </label>
            </li>)}
          </ul>
        </>}
      </div>}
      {preset === 'skill-ab' && <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked={aEnabled} onChange={event => setAEnabled(event.target.checked)} />{t('skillWorkbench.workbenchExperiments.groupAUsesV')}{version}</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={bEnabled} onChange={event => setBEnabled(event.target.checked)} />{t('skillWorkbench.workbenchExperiments.groupBUsesASkill')}</label>
        <label>{t('skillWorkbench.workbenchExperiments.groupBVersion') + ' '}<select className={insightSelectClass} required={bEnabled} disabled={!bEnabled} value={compareVersion}
          onChange={event => setCompareVersion(event.target.value)}>
          <option value="">{t('skillWorkbench.workbenchExperiments.selectVersion')}</option>
          {catalog.versions.map(item => <option key={item} value={item}>v{item}</option>)}
        </select></label>
      </div>}
      {source === 'existing' && (!datasetId || cases.length > 0) && <WorkbenchTraceSetup
        key={JSON.stringify([preset, datasetDigest])} projectId={projectId} cases={datasetId ? cases : undefined} ab={abExisting}
        selectedTraces={traces} selectedEvidence={mappings} onTraces={setTraces}
        onEvidence={(caseId, evidence) => setMappings(value => {
          const next = new Map(value);
          if (evidence) next.set(caseId, evidence);
          else next.delete(caseId);
          return next;
        })} />}
      {source === 'existing' && preset === 'use-case' && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={watchMode} onChange={event => setWatchMode(event.target.checked)} />{t('skillWorkbench.workbenchExperiments.evaluateMatchingTracesAsTheyArrive')}</label>}
      {needsTarget && <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.executionTarget')}<select className={selectClass} required value={destination} onChange={event => setDestination(event.target.value)}>
            <option value="">{t('skillWorkbench.workbenchExperiments.selectAnExecutionTargetThatSupportsSkillSnapshots')}</option>
            {targets.map(item => <option key={item.key} value={item.key}>{item.key} · {item.platform} · {item.version}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.agentRuntimeModel')}<select key={destination} name="model" className={selectClass}
            defaultValue={destination === executionSeed?.executionTarget ? executionSeed?.model : undefined} required={preset === 'trigger'}>
            <option value="">{preset === 'trigger' ? t('skillWorkbench.workbenchExperiments.selectModel') : t('skillWorkbench.workbenchExperiments.useTheExecutionTargetSDefaultModel')}</option>
            {target?.models.map(item => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.executionTimeoutPerAttemptSeconds')}
          <Input key={destination} name="timeout" type="number" min={30} max={maxTimeout} step={1} required
            defaultValue={Math.min(executionSeed?.agentTimeoutSeconds ?? 300, maxTimeout)} />
        </label>
        <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.executionConcurrency')}
          <Input key={destination} name="concurrency" type="number" min={1} max={maxConcurrency} step={1} required
            readOnly={maxConcurrency === 1} defaultValue={Math.min(executionSeed?.executionConcurrency ?? 1, maxConcurrency ?? Infinity)} />
        </label>
      </div>}
      {needsTarget && runtimeDefinitions.length > 0 &&
        <WorkbenchAgentOptions key={destination} definitions={runtimeDefinitions} saved={executionSeed?.executionTarget === destination ? executionSeed.agentOptions : undefined} />}
      {evaluatorOptions.length > 0 && <div className="space-y-2 text-sm">
        <p className="font-medium">{t('skillWorkbench.workbenchExperiments.evaluatorsLeaveBlankForDefaults')}</p>
        {evaluatorOptions.map(item => <label className="flex gap-2" key={`${item.key}@${item.version}`}>
          <input type="checkbox" checked={refs.some(ref => ref.key === item.key && ref.version === item.version)}
            onChange={event => {
              const checked = event.target.checked;
              setRefs(current => checked ? [...current.filter(ref => ref.key !== item.key), { key: item.key, version: item.version }] :
                current.filter(ref => ref.key !== item.key || ref.version !== item.version));
            }} />{item.key} · {item.version}
        </label>)}
      </div>}
      {evaluatorOptionsSupported && <WorkbenchEvaluatorOptions key={preset} evaluators={chosenEvaluators}
        configs={seed?.evaluatorConfigs} execution={seed?.evaluatorExecutionConfig} />}
      <Button type="submit" size="sm" disabled={!caseCount}>{save.busy ? t('skillWorkbench.workbenchExperiments.creating') : t('skillWorkbench.workbenchExperiments.createAndStartExperiment')}</Button>
    </fieldset>
    {created && <div className="flex flex-wrap items-center gap-2 text-sm">
      <Link href={`/experiments/${encodeURIComponent(created.experiment.id)}`} className="text-primary hover:underline">{t('skillWorkbench.workbenchExperiments.viewTheCreatedExperiment')}</Link>
      <Button type="button" size="sm" variant="outline" disabled={start.busy} onClick={() => startCreated(created)}>
        {start.busy ? t('skillWorkbench.workbenchExperiments.starting') : t('skillWorkbench.workbenchExperiments.retryStart')}
      </Button>
      {!start.busy && <Button type="button" size="sm" variant="ghost" onClick={() => { setCreated(undefined); onChanged(); }}>{t('skillWorkbench.workbenchExperiments.backToExperiments')}</Button>}
    </div>}
    {(problem || save.error || start.error || draftTrigger.error) && <p role="alert" className="break-words text-sm text-error">
      {problem || save.error || start.error || draftTrigger.error}
    </p>}
  </form>;
}

export function WorkbenchExperiments({ projectId, name, version, sessionId, onChanged }: WorkbenchAsset & {
  projectId: string;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const copy = useEvaluationMutation();
  const reuse = useEvaluationMutation();
  const [seed, setSeed] = useState<{ source: string; draft: WorkbenchExperimentDraft }>();
  const [seedRevision, setSeedRevision] = useState(0);
  const [revision, setRevision] = useState(0);
  const [taskId, setTaskId] = useState<string>();
  const [comparisonId, setComparisonId] = useState<string>();
  const [taskRefresh, setTaskRefresh] = useState(0);
  const [previous, setPrevious] = useState<WorkbenchExperimentCatalog>();
  const refreshTask = useCallback(() => setTaskRefresh(value => value + 1), []);
  const read = useCallback((signal: AbortSignal) => api.experiments(projectId, { name, version, sessionId }, signal),
    [projectId, name, version, sessionId, revision]);
  const result = useInsightRead(read);
  const catalog = result?.data ?? previous;
  function refresh() {
    if (result?.data) setPrevious(result.data);
    setRevision(value => value + 1);
  }
  return <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{t('skillWorkbench.workbenchExperiments.skillExperimentsV')}{version}</h3>
      <Button type="button" size="sm" variant="outline" onClick={refresh}>{t('skillWorkbench.workbenchExperiments.refreshExperimentsAndDatasets')}</Button>
    </div>
    <InsightReadState state={result} loading={t('skillWorkbench.workbenchExperiments.loadingExperimentsAndDatasets')} />
    {(copy.error || reuse.error) && <p role="alert" className="break-words text-sm text-error">{copy.error || reuse.error}</p>}
    {catalog && <>
      {!catalog.experiments.length && <p className="text-sm text-foreground-muted">{t('skillWorkbench.workbenchExperiments.thisVersionHasNoWorkbenchExperiments')}</p>}
      <ul className="divide-y divide-border rounded-md border-border">
        {catalog.experiments.map(item => <li key={item.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
          <Link className="font-medium text-primary hover:underline" href={`/experiments/${encodeURIComponent(item.id)}`}>{item.name}</Link>
          <span>{presets(t)[item.preset]} · {statuses(t).get(item.status) ?? item.status} · {item.caseCount}{' ' + t('skillWorkbench.workbenchExperiments.cases')}</span>
          {item.preset !== 'retest' && <>
            <Button type="button" size="sm" variant="outline" disabled={copy.busy} onClick={() => void copy.run(item.id, async (signal, key) => {
              const next = await management.copyExperiment(projectId, item.id, key, signal);
              if (!signal.aborted) router.push(`/experiments/${encodeURIComponent(next.id)}`);
            })}>{t('skillWorkbench.workbenchExperiments.experimentWithTheSameSettings')}</Button>
            <Button type="button" size="sm" variant="outline" disabled={reuse.busy} onClick={() => void reuse.run(item.id, async signal => {
              const next = await api.experiments(projectId, { name, version, sessionId }, signal, item.id);
              if (signal.aborted || !next.reusableDraft) return;
              setSeed({ source: item.name, draft: next.reusableDraft });
              setSeedRevision(value => value + 1);
            })}>{t('skillWorkbench.workbenchExperiments.reuseAndEditSettings')}</Button>
          </>}
          {(item.grayscaleTaskId || item.preset === 'skill-ab') && <Button type="button" size="sm" variant="outline" onClick={() => {
            setTaskId(item.grayscaleTaskId);
            setComparisonId(item.grayscaleTaskId ? undefined : item.id);
          }}>{t('skillWorkbench.workbenchExperiments.viewExecutionDetails')}</Button>}
        </li>)}
      </ul>
      {taskId && <section className="space-y-2 rounded-md border border-border p-3">
        <Button type="button" size="sm" variant="ghost" onClick={() => setTaskId(undefined)}>{t('skillWorkbench.workbenchExperiments.closeExecutionDetails')}</Button>
        <GrayscaleTaskDetails key={taskId} projectId={projectId} taskId={taskId} refresh={taskRefresh} onChanged={refreshTask} />
      </section>}
      {comparisonId && <section className="space-y-2 rounded-md border border-border p-3">
        <Button type="button" size="sm" variant="ghost" onClick={() => setComparisonId(undefined)}>{t('skillWorkbench.workbenchExperiments.closeExecutionDetails')}</Button>
        <WorkbenchComparisonDetails key={comparisonId} projectId={projectId} id={comparisonId} />
      </section>}
      {seed && <div className="flex items-center gap-2 text-sm">
        <p>{t('skillWorkbench.workbenchExperiments.reusedSettingsFrom', { source: seed.source })}</p>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setSeed(undefined); setSeedRevision(value => value + 1); }}>{t('skillWorkbench.workbenchExperiments.clearReusedSettings')}</Button>
      </div>}
      <WorkbenchExperimentSetup key={seedRevision} projectId={projectId} name={name} version={version} sessionId={sessionId} catalog={catalog}
        seed={seed?.draft} onChanged={refresh} onCreated={next => {
          setTaskId(next.grayscaleTaskId);
          setComparisonId(next.experiment.preset === 'skill-ab' && !next.grayscaleTaskId ? next.experiment.id : undefined);
          refresh();
          onChanged();
        }} />
    </>}
  </section>;
}

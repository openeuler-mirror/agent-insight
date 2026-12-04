'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { FlaskConical, GitCompareArrows, MousePointerClick, Rows3 } from 'lucide-react';
import { ExperimentStepper, experimentSteps } from '@/components/evaluation/ExperimentStepper';
import { ExperimentDetail } from '@/components/evaluation/ExperimentWorkspace';
import { ExperimentRenameButton } from '@/components/evaluation/ExperimentRenameButton';
import { GrayscaleTaskDetails } from '@/components/evaluation/GrayscaleEvaluation';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/evaluation/InsightReadState';
import { useEvaluationMutation } from '@/components/evaluation/useEvaluationMutation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createEvaluationClient, type EvaluatorRef, type ExperimentEvidence } from '@/lib/api/evaluation';
import { createExperimentManagementApi } from '@/lib/api/experiment-management';
import { createModelConfigClient } from '@/lib/api/model-config';
import { createSpecializedEvaluationApi } from '@/lib/api/specialized-evaluation';
import { createWorkbenchEvaluationApi, type CreatedWorkbenchExperiment, type WorkbenchAsset, type WorkbenchDataset,
  type WorkbenchExperiment, type WorkbenchExperimentCatalog, type WorkbenchExperimentDraft, type WorkbenchPreset, type WorkbenchTraceInput } from '@/lib/api/workbench-evaluation';

import { readWorkbenchEvaluatorConfiguration, readWorkbenchRuntimeOptions } from '@/lib/api/workbench-run-options';
import { errorMessage } from '@/lib/errors/api-request';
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
const experimentPresets = [
  { key: 'trigger', icon: MousePointerClick, description: 'skillWorkbench.workbenchExperiments.presetTriggerDescription',
    action: 'skillWorkbench.workbenchExperiments.newTriggerExperiment' },
  { key: 'use-case', icon: Rows3, description: 'skillWorkbench.workbenchExperiments.presetUseCaseDescription',
    action: 'skillWorkbench.workbenchExperiments.newCaseExperiment' },
  { key: 'skill-ab', icon: GitCompareArrows, description: 'skillWorkbench.workbenchExperiments.presetComparisonDescription',
    action: 'skillWorkbench.workbenchExperiments.newVersionExperiment' },
] as const;

function WorkbenchExperimentSetup({ projectId, name, version, sessionId, catalog, preset, seed, close, onChanged, onCreated }: WorkbenchAsset & {
  projectId: string;
  catalog: WorkbenchExperimentCatalog;
  preset: WorkbenchPreset;
  seed?: { source: string; draft: WorkbenchExperimentDraft };
  close: () => void;
  onChanged: () => void;
  onCreated: (experiment: CreatedWorkbenchExperiment) => void;
}) {
  const { t } = useI18n();
  const save = useEvaluationMutation();
  const start = useEvaluationMutation();
  const draftTrigger = useEvaluationMutation();
  const draft = seed?.draft;
  const datasetSeed = draft && 'dataset' in draft ? draft.dataset : undefined;
  const evidenceSeed = draft && 'evidence' in draft ? draft.evidence : undefined;
  const traceSeed = draft && 'traces' in draft ? draft.traces : evidenceSeed?.map(item => ({ traceId: item.traceId, revision: item.revision }));
  const executionSeed = draft && 'executionTarget' in draft ? draft : undefined;
  const [step, setStep] = useState(1);
  const [visited, setVisited] = useState(1);
  const [source, setSource] = useState<'existing' | 'generate'>(draft?.traceSource ?? (preset === 'use-case' ? 'existing' : 'generate'));
  const [datasetId, setDatasetId] = useState(datasetSeed?.id ?? '');
  const [generated, setGenerated] = useState<WorkbenchDataset>();
  const [excluded, setExcluded] = useState<string[]>([]);
  const [included, setIncluded] = useState(() => draft && 'caseIds' in draft ? draft.caseIds : undefined);
  const [refs, setRefs] = useState<EvaluatorRef[]>(() => draft?.evaluators ??
    (preset === 'trigger' ? catalog.evaluators.filter(item => item.key === 'preset-skill-trigger' && item.eligiblePresets.includes(preset))
      .map(({ key, version: evaluatorVersion }) => ({ key, version: evaluatorVersion })) : []));
  const [traces, setTraces] = useState<WorkbenchTraceInput[]>(traceSeed ?? []);
  const [mappings, setMappings] = useState<ReadonlyMap<string, ExperimentEvidence>>(() =>
    new Map(evidenceSeed?.map(item => [item.caseId, item])));
  const [destination, setDestination] = useState(executionSeed?.executionTarget ?? '');
  const [compareVersion, setCompareVersion] = useState(draft?.compareVersion?.toString() ?? catalog.versions.find(candidate => candidate !== version)?.toString() ?? '');
  const [aEnabled, setAEnabled] = useState(draft?.versionAEnabled ?? true);
  const [bEnabled, setBEnabled] = useState(draft?.versionBEnabled ?? true);
  const [modelConfigId, setModelConfigId] = useState('');
  const [watchMode, setWatchMode] = useState(Boolean(draft && 'watchMode' in draft && draft.watchMode));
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
  const comparisonReady = preset !== 'skill-ab' || (aEnabled || bEnabled) &&
    (!bEnabled || Boolean(compareVersion) && (!aEnabled || Number(compareVersion) !== version));
  const referenceRows = datasetId && acceptsDataset ? cases : traces.map(item => ({
    id: item.traceId, input: item.traceId, expectedOutput: '', values: {},
  }));
  const editReferences = source === 'existing' && preset === 'use-case';
  const triggerLabels = preset === 'trigger' ? datasetResult?.data?.cases.map(item => item.values.should_trigger) : undefined;
  const invalidTriggerDataset = triggerLabels && (!triggerLabels.includes(true) || !triggerLabels.includes(false) ||
    triggerLabels.some(label => typeof label !== 'boolean'));
  const invalidTriggerSelection = preset === 'trigger' && (!cases.some(item => item.values.should_trigger === true) ||
    !cases.some(item => item.values.should_trigger === false));
  const needsReferenceDataset = preset === 'use-case';
  const designReady = comparisonReady && (!needsReferenceDataset || Boolean(datasetResult?.data)) &&
    (preset !== 'trigger' || Boolean(triggerLabels && !invalidTriggerDataset));
  const traceReady = caseCount > 0 && !invalidTriggerSelection && (!editReferences || referenceRows.every(item => mappings.has(item.id)));
  const referencesReady = !editReferences || referenceRows.every(item => Boolean((mappings.get(item.id)?.referenceOutput ?? item.expectedOutput).trim()));
  const stepReady = [designReady, traceReady, referencesReady];
  const firstIncomplete = stepReady.findIndex(ready => !ready);
  const availableThrough = Math.min(visited, firstIncomplete < 0 ? experimentSteps.length : firstIncomplete + 1);
  const nextReady = stepReady[step - 1];

  function move(next: number) {
    setProblem('');
    setStep(next);
    setVisited(previous => Math.max(previous, next));
  }

  function setReference(caseId: string, referenceOutput: string) {
    setMappings(previous => {
      const existing = previous.get(caseId);
      if (!existing) return previous;
      return new Map(previous).set(caseId, { ...existing, referenceOutput });
    });
  }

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

  return <form noValidate className="space-y-3 rounded-md border border-border p-4" onSubmit={event => {
    event.preventDefault();
    if (created || disabled) return;
    if (step < experimentSteps.length) {
      if (nextReady) move(step + 1);
      return;
    }
    if (!designReady || !traceReady || !referencesReady || !chosenEvaluators.length) return;
    const executionFields = event.currentTarget.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-workbench-step="4"] input, [data-workbench-step="4"] select');
    if (Array.from(executionFields).some(field => !field.reportValidity())) return;
    setProblem('');
    const data = new FormData(event.currentTarget);
    const model = String(data.get('model') ?? '').trim();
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
      name: String(data.get('name') ?? '').trim() || undefined,
      evaluators: chosenEvaluators.map(({ key, version: evaluatorVersion }) => ({ key, version: evaluatorVersion })),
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={close}>{t('skillWorkbench.workbenchExperiments.backToExperiments')}</Button>
        {seed && <p className="text-sm text-foreground-muted">{t('skillWorkbench.workbenchExperiments.reusedSettingsFrom', { source: seed.source })}</p>}
      </div>
      <ExperimentStepper currentStep={step} availableThrough={availableThrough} disabled={disabled || Boolean(created)}
        summaries={[presets(t)[preset], caseCount ? String(caseCount) : '', '', chosenEvaluators.length ? String(chosenEvaluators.length) : '']}
        onNavigate={move} />
      <fieldset className="space-y-3" hidden={step !== 1} data-workbench-step="1">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.experimentName')}<Input name="name" maxLength={120} defaultValue={draft?.name} placeholder={t('skillWorkbench.workbenchExperiments.leaveBlankToGenerateAName')} /></label>
          <div className="space-y-1 text-sm">
            <p className="font-medium">{t('skillWorkbench.workbenchExperiments.experimentType')}</p>
            <p>{presets(t)[preset]}</p>
          </div>
        </div>
        {preset === 'skill-ab' && <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={aEnabled} onChange={event => setAEnabled(event.target.checked)} />{t('skillWorkbench.workbenchExperiments.groupAUsesV')}{version}</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={bEnabled} onChange={event => setBEnabled(event.target.checked)} />{t('skillWorkbench.workbenchExperiments.groupBUsesASkill')}</label>
          <label>{t('skillWorkbench.workbenchExperiments.groupBVersion') + ' '}<select className={insightSelectClass} required={bEnabled} disabled={!bEnabled} value={compareVersion}
            onChange={event => setCompareVersion(event.target.value)}>
            <option value="">{t('skillWorkbench.workbenchExperiments.selectVersion')}</option>
            {catalog.versions.map(item => <option key={item} value={item}>v{item}</option>)}
          </select></label>
        </div>}
        <div className="grid gap-3 sm:grid-cols-2">
          {acceptsDataset && <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.evaluationDataset')}<select className={selectClass} required={needsReferenceDataset || source === 'generate'} value={datasetId} onChange={event => chooseDataset(event.target.value)}>
              <option value="">{t('skillWorkbench.workbenchExperiments.selectEvaluationDataset')}</option>
              {datasets.filter(item => item.eligiblePresets.includes(preset)).map(item => <option key={item.id} value={item.id}>
                {item.name} · {item.caseCount}{' ' + t('skillWorkbench.workbenchExperiments.cases')}</option>)}
              {datasetId && datasetRevision && !datasetOption && <option value={datasetId}>{t('skillWorkbench.workbenchExperiments.originalExperimentDataset') + ' '}{datasetId}</option>}
            </select>
          </label>}
        </div>
        {needsReferenceDataset && <p className="text-sm text-foreground-muted">{t('skillWorkbench.workbenchExperiments.referenceDatasetRequired')}</p>}
        {datasetId && (preset === 'trigger' || needsReferenceDataset) &&
          <InsightReadState state={datasetResult} loading={t('skillWorkbench.workbenchExperiments.loadingEvaluationCases')} />}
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
        {invalidTriggerDataset && <p role="alert" className="text-sm text-error">
          {t('skillWorkbench.workbenchExperiments.theTriggerDatasetMustContainBothShouldTrigger')}
        </p>}
      </fieldset>
      <fieldset className="space-y-3" hidden={step !== 2} data-workbench-step="2">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-sm">{t('skillWorkbench.workbenchExperiments.traceSource')}<select className={selectClass} value={source} onChange={event => {
              setSource(event.target.value as typeof source);
              setMappings(new Map());
              setTraces([]);
            }}>
              <option value="generate">{t('skillWorkbench.workbenchExperiments.generateByRunningAnAgent')}</option>
              {preset !== 'trigger' && <option value="existing">{t('skillWorkbench.workbenchExperiments.useExistingTraces')}</option>}
            </select>
          </label>
        </div>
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
        {source === 'existing' && (!acceptsDataset || !datasetId || cases.length > 0) && <WorkbenchTraceSetup
          key={JSON.stringify([preset, datasetDigest])} projectId={projectId} cases={acceptsDataset && datasetId ? cases : undefined} ab={abExisting}
          selectedTraces={traces} selectedEvidence={mappings} onTraces={setTraces}
          onEvidence={(caseId, evidence) => setMappings(value => {
            const next = new Map(value);
            if (evidence) next.set(caseId, evidence);
            else next.delete(caseId);
            return next;
          })} />}
        {source === 'existing' && preset === 'use-case' && <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={watchMode} onChange={event => setWatchMode(event.target.checked)} />{t('skillWorkbench.workbenchExperiments.evaluateMatchingTracesAsTheyArrive')}</label>}
        {editReferences && caseCount > 0 && !traceReady && <p className="text-sm text-foreground-muted">
          {t('skillWorkbench.workbenchExperiments.selectATraceAndOutputSpanForEvery')}
        </p>}
        {invalidTriggerSelection && <p role="alert" className="text-sm text-error">
          {t('skillWorkbench.workbenchExperiments.theTriggerDatasetMustContainBothShouldTrigger')}
        </p>}
      </fieldset>
      <fieldset className="space-y-3" hidden={step !== 3} data-workbench-step="3">
        {editReferences && <p className="text-sm text-foreground-muted">{t('evaluation.experimentWizard.referenceOverrideScope')}</p>}
        {referenceRows.length > 0 ? <ul className="max-h-96 space-y-2 overflow-y-auto">
          {referenceRows.map(item => {
            const output = mappings.get(item.id)?.referenceOutput ?? item.expectedOutput;
            const trigger = 'should_trigger' in item.values && typeof item.values.should_trigger === 'boolean' ? item.values.should_trigger : undefined;
            return <li key={item.id} className="space-y-2 rounded-md border border-border p-3 text-sm">
              <p className="break-words font-medium">{item.input || item.id}</p>
              {editReferences ? <label className="grid gap-1 text-sm">
                {t('evaluation.experimentWizard.expectedOutput')}
                <textarea className="min-h-16 rounded-md border border-border bg-background p-2" value={output}
                  onChange={event => setReference(item.id, event.target.value)} />
              </label> : <p className="whitespace-pre-wrap break-words text-foreground-secondary">
                {trigger !== undefined ? t(trigger ? 'skillWorkbench.workbenchExperiments.shouldTrigger' : 'skillWorkbench.workbenchExperiments.shouldNotTrigger') : output || '—'}
              </p>}
            </li>;
          })}
        </ul> : <p className="text-sm text-foreground-muted">{t('evaluation.experimentAutomatic.noReference')}</p>}
      </fieldset>
      <fieldset className="space-y-3" hidden={step !== 4} data-workbench-step="4">
        {evaluatorOptions.length > 0 && <div className="space-y-2 text-sm">
          <p className="font-medium">{t('nav.evalMetrics')}</p>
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
          configs={draft?.evaluatorConfigs} execution={draft?.evaluatorExecutionConfig} />}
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
      </fieldset>
      <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-border pt-3">
        {step > 1 && <Button type="button" size="sm" variant="ghost" onClick={() => move(step - 1)}>{t('evaluation.experimentWizard.previous')}</Button>}
        {step < experimentSteps.length ? <Button type="button" size="sm" disabled={!nextReady} onClick={() => move(step + 1)}>
          {t('evaluation.experimentWizard.advance', { step: t('evaluation.experimentWizard.' + experimentSteps[step]) })}
        </Button> : <Button type="submit" size="sm" disabled={!chosenEvaluators.length || needsTarget && !target}>
          {save.busy ? t('skillWorkbench.workbenchExperiments.creating') : t('skillWorkbench.workbenchExperiments.createAndStartExperiment')}
        </Button>}
      </div>
    </fieldset>
    {created && <div className="flex flex-wrap items-center gap-2 text-sm">
      <Button type="button" size="sm" variant="ghost" disabled={start.busy} onClick={() => onCreated(created)}>
        {t('skillWorkbench.workbenchExperiments.viewTheCreatedExperiment')}
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={start.busy} onClick={() => startCreated(created)}>
        {start.busy ? t('skillWorkbench.workbenchExperiments.starting') : t('skillWorkbench.workbenchExperiments.retryStart')}
      </Button>
      {!start.busy && <Button type="button" size="sm" variant="ghost" onClick={() => { onChanged(); close(); }}>{t('skillWorkbench.workbenchExperiments.backToExperiments')}</Button>}
    </div>}
    {(problem || save.error || start.error || draftTrigger.error) && <p role="alert" className="break-words text-sm text-error">
      {problem || save.error || start.error || draftTrigger.error}
    </p>}
  </form>;
}

function WorkbenchExperimentRow({ projectId, asset, item, onOpen, onReuse, onRenamed, onRemoved }: {
  projectId: string;
  asset: WorkbenchAsset;
  item: WorkbenchExperiment;
  onOpen(item: WorkbenchExperiment): void;
  onReuse(draft: WorkbenchExperimentDraft): void;
  onRenamed(): void;
  onRemoved(): void;
}) {
  const { t, localeTag } = useI18n();
  const action = useEvaluationMutation();
  const [operation, setOperation] = useState<'copy' | 'reuse' | 'delete'>();
  const active = item.status === 'running' || item.status === 'queued';
  const copyLabel = operation === 'copy' && action.busy ? 'skillWorkbench.workbenchExperiments.startingCopy'
    : operation === 'copy' && action.error ? 'tracePage.retry' : 'skillWorkbench.workbenchExperiments.experimentWithTheSameSettings';
  return <tr className="cursor-pointer border-t border-border hover:bg-background-secondary"
    onClick={event => {
      if (!action.busy && event.target instanceof Element && !event.target.closest('button, a, input, [data-workbench-history-actions]')) onOpen(item);
    }}>
    <td className="px-4 py-3">
      <div className="flex items-center gap-1">
        <button type="button" disabled={action.busy} className="min-w-0 break-words text-left font-medium text-foreground hover:text-primary hover:underline"
          onClick={() => onOpen(item)}>{item.name}</button>
        <ExperimentRenameButton projectId={projectId} experimentId={item.id} name={item.name} onRenamed={onRenamed} disabled={action.busy} />
      </div>
      <p className="break-all text-[10px] text-foreground-muted">{item.id}</p>
    </td>
    <td className="px-4 py-3 text-foreground-secondary">{presets(t)[item.preset]}</td>
    <td className="whitespace-nowrap px-4 py-3 text-foreground-secondary">{item.caseCount} {t('skillWorkbench.workbenchExperiments.cases')}</td>
    <td className="px-4 py-3"><span className="whitespace-nowrap rounded bg-background-secondary px-2 py-1 text-[10px] text-foreground-secondary">
      {statuses(t).get(item.status) ?? item.status}
    </span></td>
    <td className="px-4 py-3 text-foreground-muted"><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString(localeTag, { hour12: false })}</time></td>
    <td data-workbench-history-actions className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {item.preset !== 'retest' && <>
          <button type="button" disabled={action.busy} className="text-primary hover:underline disabled:opacity-50"
            onClick={() => {
              setOperation('copy');
              void action.run('copy', async (signal, key) => {
                const next = await management.copyExperiment(projectId, item.id, key, signal);
                if (!signal.aborted) onOpen({ ...item, id: next.id, grayscaleTaskId: undefined });
              });
            }}>{t(copyLabel)}</button>
          <button type="button" disabled={action.busy} className="text-primary hover:underline disabled:opacity-50"
            onClick={() => {
              setOperation('reuse');
              void action.run('reuse', async signal => {
                const next = await api.experiments(projectId, asset, signal, item.id);
                if (!signal.aborted && next.reusableDraft) onReuse(next.reusableDraft);
              });
            }}>{t('skillWorkbench.workbenchExperiments.reuseAndEditSettings')}</button>
        </>}
        <button type="button" disabled={action.busy} className="text-error hover:underline disabled:opacity-50"
          onClick={() => {
            if (!window.confirm(t(active ? 'evaluation.experimentManagement.deleteThisExperimentRunningTasksWill' : 'evaluation.experimentList.confirmDelete'))) return;
            setOperation('delete');
            void action.run('delete', async signal => {
              await management.deleteExperiment(projectId, item.id, signal);
              if (!signal.aborted) onRemoved();
            });
          }}>{t(active ? 'evaluation.experimentList.stopAndDelete' : 'common.delete')}</button>
      </div>
      {action.error && <p role="alert" className="mt-2 max-w-sm whitespace-normal break-words text-xs text-error">{action.error}</p>}
    </td>
  </tr>;
}

export function WorkbenchExperiments({ projectId, name, version, sessionId, onChanged }: WorkbenchAsset & {
  projectId: string;
  onChanged?: () => void;
}) {
  const { t } = useI18n();
  const [setup, setSetup] = useState<{ preset: WorkbenchPreset; seed?: { source: string; draft: WorkbenchExperimentDraft } }>();
  const [selected, setSelected] = useState<WorkbenchExperiment>();
  const [revision, setRevision] = useState(0);
  const [taskRefresh, setTaskRefresh] = useState(0);
  const [previous, setPrevious] = useState<WorkbenchExperimentCatalog>();
  const refreshTask = useCallback(() => setTaskRefresh(value => value + 1), []);
  const read = useCallback((signal: AbortSignal) => api.experiments(projectId, { name, version, sessionId }, signal),
    [projectId, name, version, sessionId, revision]);
  const result = useInsightRead(read);
  const catalog = result?.data ?? previous;
  const refresh = useCallback(() => {
    if (result?.data) setPrevious(result.data);
    setRevision(value => value + 1);
  }, [result]);
  useEffect(() => {
    if (setup || selected || !catalog?.experiments.some(item => item.status === 'queued' || item.status === 'running')) return;
    const timer = window.setTimeout(refresh, 2500);
    return () => window.clearTimeout(timer);
  }, [catalog, refresh, selected, setup]);

  function openResult(experiment: WorkbenchExperiment) {
    setTaskRefresh(0);
    setSelected(experiment);
  }

  function describeSource(item: WorkbenchExperiment) {
    if (!item.traceSource) return '—';
    return t(item.traceSource === 'generate' ? 'skillWorkbench.workbenchExperiments.generateByRunningAnAgent'
      : 'skillWorkbench.workbenchExperiments.useExistingTraces');
  }
  if (setup && catalog) return <WorkbenchExperimentSetup projectId={projectId} name={name} version={version} sessionId={sessionId}
    catalog={catalog} preset={setup.preset} seed={setup.seed} close={() => setSetup(undefined)} onChanged={refresh}
    onCreated={next => {
      openResult({ ...next.experiment, grayscaleTaskId: next.grayscaleTaskId ?? next.experiment.grayscaleTaskId });
      setSetup(undefined);
      refresh();
      onChanged?.();
    }} />;
  if (selected) return <ExperimentDetail key={selected.id} projectId={projectId} id={selected.id} embedded={{
    preset: selected.preset, traceSource: selected.traceSource,
    label: [presets(t)[selected.preset], selected.traceSource && describeSource(selected)].filter(Boolean).join(' · '),
    onBack: () => { setSelected(undefined); refresh(); onChanged?.(); },
    skillComparison: selected.preset === 'skill-ab' && !selected.grayscaleTaskId,
    executionDetails: selected.grayscaleTaskId && <div className="mt-4">
      <GrayscaleTaskDetails projectId={projectId} taskId={selected.grayscaleTaskId} refresh={taskRefresh} onChanged={refreshTask} />
    </div>,
  }} />;

  return <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-base font-semibold">{t('skillWorkbench.workbenchExperiments.skillExperiments')}</h3>
      <Button type="button" size="sm" variant="outline" onClick={refresh}>{t('skillWorkbench.workbenchExperiments.refreshExperimentsAndDatasets')}</Button>
    </div>
    <InsightReadState state={result} loading={t('skillWorkbench.workbenchExperiments.loadingExperimentsAndDatasets')} />
    {catalog && <>
      <div data-workbench-presets className="grid gap-3 md:grid-cols-3">
        {experimentPresets.map(({ key, icon: Icon, description, action }) => <button key={key} type="button"
          className="rounded-xl border border-border bg-card p-4 text-left transition-colors hover:border-primary focus-visible:outline-2 focus-visible:outline-primary"
          onClick={() => setSetup({ preset: key })}>
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary-subtle text-primary"><Icon className="size-4" aria-hidden /></span>
          <b className="mt-3 block text-sm text-foreground">{presets(t)[key]}</b>
          <p className="mt-1 text-[11px] leading-5 text-foreground-muted">{t(description)}</p>
          <span className="mt-3 block text-[11px] font-medium text-primary">{t(action)} <span aria-hidden>→</span></span>
        </button>)}
      </div>
      <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-card" aria-labelledby="workbench-experiment-history">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <FlaskConical className="size-4 shrink-0 text-primary" aria-hidden />
          <h4 id="workbench-experiment-history" className="text-sm font-semibold">{t('skillWorkbench.workbenchExperiments.history')}</h4>
          <span className="ml-auto text-[10px] text-foreground-muted">{t('skillWorkbench.workbenchExperiments.historyScope', { version })}</span>
        </header>
        {!catalog.experiments.length ? <p className="p-10 text-center text-xs text-foreground-muted">
          {t('skillWorkbench.workbenchExperiments.emptyHistory', { version })}
        </p>
          : <div className="overflow-auto">
            <table className="min-w-[660px] table-auto text-left text-xs">
              <thead className="bg-background-secondary text-foreground-muted"><tr>
                {['skillWorkbench.workbenchExperiments.experimentName', 'skillWorkbench.workbenchExperiments.template', 'skillWorkbench.workbenchExperiments.dataSource',
                  'tracePage.columnStatus', 'evaluation.experimentList.created', 'tracePage.columnActions'].map(key =>
                  <th key={key} scope="col" className="px-4 py-2 text-[10px] font-medium">{t(key)}</th>)}
              </tr></thead>
              <tbody>{catalog.experiments.map(item => <WorkbenchExperimentRow key={item.id}
                projectId={projectId} asset={{ name, version, sessionId }} item={item}
                onOpen={next => {
                  openResult(next);
                  if (next.id !== item.id) { refresh(); onChanged?.(); }
                }}
                onReuse={draft => setSetup({ preset: draft.preset, seed: { source: item.name, draft } })}
                onRenamed={refresh} onRemoved={() => { refresh(); onChanged?.(); }} />)}</tbody>
            </table>
          </div>}
      </section>
    </>}
  </section>;
}

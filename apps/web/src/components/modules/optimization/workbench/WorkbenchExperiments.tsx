'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { FlaskConical, GitCompareArrows, MousePointerClick, Plus, Rows3, Trash2 } from 'lucide-react';
import { useBenchmarkExperiment } from '@/components/modules/evaluation/BenchmarkExperimentForm';
import { ExperimentListActions } from '@/components/modules/evaluation/ExperimentListActions';
import type { BenchmarkPlan } from '@/lib/api/modules/evaluation/benchmark';
import { createUiError } from '@/i18n/client-message';
import { isNativeBenchmarkExperiment } from '@/lib/modules/evaluation/harbor-report';
import { ExperimentStepper, experimentSteps } from '@/components/modules/evaluation/ExperimentStepper';
import { ExperimentExecutionCases } from '@/components/modules/evaluation/ExperimentExecutionCases';
import { DatasetExpectedAnswers, TraceExpectedAnswers } from '@/components/modules/evaluation/ExperimentExpectedAnswers';
import { ExperimentEvaluatorPicker } from '@/components/modules/evaluation/ExperimentEvaluatorPicker';
import { ExperimentDetail } from '@/components/modules/evaluation/ExperimentWorkspace';
import { ExperimentRenameButton } from '@/components/modules/evaluation/ExperimentRenameButton';
import { GrayscaleTaskDetails } from '@/components/modules/evaluation/GrayscaleEvaluation';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { useEvaluationMutation } from '@/components/modules/evaluation/useEvaluationMutation';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createEvaluationClient, type DatasetVersion, type EvaluatorRef, type ExperimentEvidence } from '@/lib/api/modules/evaluation/evaluation';
import { createEvaluationRequests } from '@/lib/api/modules/evaluation/evaluation-requests';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { experimentAgentChoices, experimentAgentKey } from '@/lib/modules/evaluation/experiment-agent-choices';
import { defaultExperimentName } from '@/lib/modules/evaluation/experiment-automatic';
import { evaluatorSelectionContext, selectedEvaluatorIssue } from '@/lib/modules/evaluation/experiment-evaluator-selection';
import { experimentTraceSelectionLimit } from '@/lib/modules/evaluation/experiment-trace-source';
import { experimentSpanOutput } from '@/lib/modules/evaluation/experiment-reference-import';
import { createModelConfigClient } from '@/lib/api/modules/foundation/model-config/model-config';
import { createSpecializedEvaluationApi } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { createWorkbenchEvaluationApi, workbenchBenchmarkSkill, workbenchSkillGroups, type CreatedWorkbenchExperiment, type WorkbenchAsset, type WorkbenchDataset,
  type WorkbenchExperiment, type WorkbenchExperimentCatalog, type WorkbenchExperimentDraft, type WorkbenchPreset, type WorkbenchTraceInput } from '@/lib/api/modules/evaluation/workbench-evaluation';

import { readWorkbenchEvaluatorConfiguration, readWorkbenchRuntimeOptions } from '@/lib/api/modules/evaluation/workbench-run-options';
import { editableDataset } from '@/lib/modules/evaluation/dataset-presentation';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { WorkbenchAgentOptions, WorkbenchEvaluatorOptions } from './WorkbenchRunOptions';
import { WorkbenchTraceSetup } from './WorkbenchTraceSetup';

const api = createWorkbenchEvaluationApi();
const evaluation = createEvaluationClient();
const specialized = createSpecializedEvaluationApi();
const requests = createEvaluationRequests();
const observation = createObservationClient();
const models = createModelConfigClient();
const presets = (t: Translate): Record<WorkbenchPreset | 'retest', string> => ({ trigger: t('skillWorkbench.workbenchExperiments.triggerAnalysis'), 'use-case': t('skillWorkbench.workbenchExperiments.caseEvaluation'), 'skill-ab': t('skillWorkbench.workbenchExperiments.skillABComparison'), retest: t('optimization.skillCandidateRecords.retest') });
const statuses = (t: Translate) => (new Map([['pending', t('skillWorkbench.workbenchExperiments.notStarted')], ['queued', t('skillWorkbench.skillWorkbench.waiting')], ['running', t('nav.statusRunning')], ['completed', t('tracePage.statusSuccess')],
  ['failed', t('tracePage.statusFailed')], ['cancelled', t('platform.modelConfiguration.cancelled')], ['draft', t('skillWorkbench.workbenchExperiments.notStarted')]]));
const selectClass = 'h-[34px] w-full rounded-lg border border-input-border bg-background px-2.5 text-[13px] text-foreground';
const wizardLabel = 'mb-[7px] block text-[10.5px] font-bold uppercase tracking-[0.04em] text-foreground-muted';
const panelHeading = 'mb-1 text-sm font-extrabold';
const panelHelp = 'mb-3 text-xs leading-relaxed text-foreground-muted';
const designGrid = 'grid gap-3.5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr))]';
const traceSourceStep = 'skillWorkbench.workbenchExperiments.traceSourceStep';
const executionGrid = 'grid items-start gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr))]';
const textValue = (value: unknown) => typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
const experimentPresets = [
  { key: 'trigger', icon: MousePointerClick, description: 'skillWorkbench.workbenchExperiments.presetTriggerDescription',
    action: 'skillWorkbench.workbenchExperiments.newTriggerExperiment' },
  { key: 'use-case', icon: Rows3, description: 'skillWorkbench.workbenchExperiments.presetUseCaseDescription',
    action: 'skillWorkbench.workbenchExperiments.newCaseExperiment' },
  { key: 'skill-ab', icon: GitCompareArrows, description: 'skillWorkbench.workbenchExperiments.presetComparisonDescription',
    action: 'skillWorkbench.workbenchExperiments.newVersionExperiment' },
] as const;

type ExperimentSeed = { source: string } & (
  | { draft: WorkbenchExperimentDraft; benchmark?: never }
  | { benchmark: BenchmarkPlan; draft?: never }
);

function WorkbenchExperimentSetup({ projectId, name, version, sessionId, catalog, preset, seed, close, onChanged, onCreated }: WorkbenchAsset & {
  projectId: string;
  catalog: WorkbenchExperimentCatalog;
  preset: WorkbenchPreset;
  seed?: ExperimentSeed;
  close: () => void;
  onChanged: () => void;
  onCreated: (experiment: CreatedWorkbenchExperiment) => void;
}) {
  const { t } = useI18n();
  const save = useEvaluationMutation();
  const start = useEvaluationMutation();
  const draftTrigger = useEvaluationMutation();
  const saveTrigger = useEvaluationMutation();
  const [triggerEdits, setTriggerEdits] = useState<DatasetVersion['cases']>();
  const [triggerExpanded, setTriggerExpanded] = useState(false);
  const draft = seed?.draft;
  const initialPlan = seed?.benchmark;
  const datasetSeed = draft && 'dataset' in draft ? draft.dataset : initialPlan?.dataset;
  const evidenceSeed = draft && 'evidence' in draft ? draft.evidence : undefined;
  const traceSeed = draft && 'traces' in draft ? draft.traces : evidenceSeed?.map(item => ({ traceId: item.traceId, revision: item.revision }));
  const executionSeed = draft && 'executionTarget' in draft ? draft : undefined;
  const [step, setStep] = useState(1);
  const [editedName, setExperimentName] = useState<string>();
  const [openedAt] = useState(() => new Date());
  const experimentName = editedName ?? seed?.source ?? defaultExperimentName(t, openedAt);
  const [agentChoice, setAgentChoice] = useState(() => {
    if (initialPlan) return { name: initialPlan.agent, harness: initialPlan.platform };
    const target = catalog.executionTargets.find(item => item.key === executionSeed?.executionTarget);
    return target?.agent ? { name: target.agent, harness: target.platform } : undefined;
  });
  const agentId = agentChoice ? experimentAgentKey(agentChoice.harness, agentChoice.name) : '';
  const [visited, setVisited] = useState(1);
  const [ordinarySource, setSource] = useState<'existing' | 'generate'>(draft?.traceSource ?? (preset === 'use-case' ? 'existing' : 'generate'));
  const [datasetId, setDatasetId] = useState(datasetSeed?.id ?? '');
  const [generated, setGenerated] = useState<WorkbenchDataset>();
  const [included, setIncluded] = useState(() => draft && 'caseIds' in draft ? draft.caseIds : initialPlan?.caseIds);
  const [refs, setRefs] = useState<EvaluatorRef[]>(() => initialPlan?.additionalEvaluators ?? draft?.evaluators ??
    (preset === 'trigger' ? catalog.evaluators.filter(item => item.key === 'preset-skill-trigger' && item.eligiblePresets.includes(preset))
      .map(({ key, version: evaluatorVersion }) => ({ key, version: evaluatorVersion })) : []));
  const [traces, setTraces] = useState<WorkbenchTraceInput[]>(traceSeed ?? []);
  const [mappings, setMappings] = useState<ReadonlyMap<string, ExperimentEvidence>>(() =>
    new Map(evidenceSeed?.map(item => [item.caseId, item])));
  const [destination, setDestination] = useState(executionSeed?.executionTarget ?? '');
  const [model, setModel] = useState(executionSeed?.model ?? '');
  const [seconds, setSeconds] = useState(String(executionSeed?.agentTimeoutSeconds ?? 300));
  const [concurrency, setConcurrency] = useState(String(executionSeed?.executionConcurrency ?? 1));
  const [groups, setGroups] = useState(() => workbenchSkillGroups(version, catalog.versions, draft, initialPlan?.agentSkill));
  const aEnabled = groups.control !== null;
  const bEnabled = groups.skill !== null;
  const groupLabel = (value: number | null) => value === null ? t('skillWorkbench.workbenchExperiments.withoutSkill') : 'v' + value;
  const [modelConfigId, setModelConfigId] = useState('');
  const [watchMode, setWatchMode] = useState(Boolean(draft && 'watchMode' in draft && draft.watchMode));
  const [created, setCreated] = useState<CreatedWorkbenchExperiment>();
  const [problem, setProblem] = useState('');
  const datasets = generated ? [generated, ...catalog.datasets.filter(ref => ref.id !== generated.id)] : catalog.datasets;
  const datasetOption = datasets.find(ref => ref.id === datasetId);
  const datasetRevision = included && datasetSeed?.id === datasetId ? datasetSeed.revision : datasetOption?.revision;
  const datasetDigest = included && datasetSeed?.id === datasetId ? datasetSeed.digest : datasetOption?.digest;
  const harnessLabels = new Map([
    ['opencode', t('skillWorkbench.workbenchExperiments.openCode')],
    ['xiaoo', t('skillWorkbench.workbenchExperiments.xiaoO')],
    ['openjiuwen', t('skillWorkbench.workbenchExperiments.jiuwen')],
  ]);
  const readDataset = useCallback(async (signal: AbortSignal) => {
    const value = await evaluation.get(projectId, datasetId, datasetRevision, signal);
    if (value.id !== datasetId || value.revision !== datasetRevision || value.digest !== datasetDigest) {
      throw new Error(t('skillWorkbench.workbenchExperiments.theEvaluationDatasetVersionChangedRefreshAndSelect'));
    }
    return value;
  }, [projectId, datasetId, datasetRevision, datasetDigest]);
  const datasetResult = useInsightRead(readDataset, Boolean(datasetId && datasetRevision && datasetDigest));
  const dataset = datasetResult?.data;
  const isBenchmark = (dataset?.datasetKind ?? datasetOption?.datasetKind) === 'benchmark' ||
    (!dataset && initialPlan?.dataset.id === datasetId);
  const source = isBenchmark ? 'generate' : ordinarySource;
  const benchmarkDescription = preset === 'skill-ab'
    ? t('skillWorkbench.workbenchExperiments.benchmarkComparison', { a: groupLabel(groups.control), b: groupLabel(groups.skill) })
    : t('skillWorkbench.workbenchExperiments.benchmarkRun', { name, version });
  const allCases = dataset?.cases ?? [];
  const selectedIds = new Set(included ?? (isBenchmark ? [] : allCases.map(item => item.id)));
  const cases = allCases.filter(item => selectedIds.has(item.id));
  const readEvaluators = useCallback(async (signal: AbortSignal) => (await evaluation.listEvaluators(projectId, signal, false, true)).items, [projectId]);
  const evaluatorResult = useInsightRead(readEvaluators, step === 4);
  const prepared = useCallback(() => {
    setVisited(previous => Math.max(previous, 3));
    setStep(3);
  }, []);
  const benchmark = useBenchmarkExperiment({
    projectId, dataset: isBenchmark ? dataset : undefined, step, caseIds: selectedIds,
    initialPlan: initialPlan?.dataset.id === datasetId ? initialPlan : undefined,
    agent: agentChoice?.name ?? '', agentHarness: agentChoice?.harness,
    agentSkill: isBenchmark ? workbenchBenchmarkSkill(name, version, preset === 'skill-ab' ? groups : undefined) : undefined,
    evaluators: evaluatorResult?.data ?? [], onReady: prepared,
  });
  const eligibleTargets = catalog.executionTargets.filter(target => target.supportsSkillSnapshot && (preset === 'trigger' ? target.supportsTriggerRouting : target.platform !== 'model'));
  const readAgents = useCallback((signal: AbortSignal) => requests.wizardAgents(projectId, signal), [projectId]);
  const agentResult = useInsightRead(readAgents, preset !== 'trigger');
  const agents = experimentAgentChoices(agentResult?.data?.agents, isBenchmark, benchmark.targets, { harbor: isBenchmark });
  const deviceAgents = new Map<string, { name: string; harness: string; label: string; traceAgentName?: string }>(isBenchmark ? [] : eligibleTargets.flatMap(item => item.agent
    ? [[experimentAgentKey(item.platform, item.agent), { name: item.agent, harness: item.platform, label: item.agent, traceAgentName: undefined }] as const] : []));
  for (const agent of agents.filter(item => !item.disabled)) deviceAgents.set(agent.id, agent);
  const selectedAgent = agentId ? deviceAgents.get(agentId) : undefined;
  const targets = eligibleTargets.filter(target => !selectedAgent || !target.agent ||
    experimentAgentKey(target.platform, target.agent) === agentId);
  const target = targets.find(item => item.key === destination) ?? targets[0];
  const targetKey = target?.key ?? '';
  const runtimeModel = target?.models.includes(model) ? model : '';
  const evaluatorCards = catalog.evaluators.filter(item => item.eligiblePresets.includes(preset)).map(item =>
    evaluatorResult?.data?.find(card => card.key === item.key && card.version === item.version) ?? { ...item, required: [] });
  const evaluatorOptions = catalog.evaluators.filter(item => item.eligiblePresets.includes(preset));
  const chosenEvaluators = evaluatorOptions.filter(item => refs.some(ref => ref.key === item.key && ref.version === item.version));
  const evaluatorOptionsSupported = catalog.evaluatorOptionsSupported !== false;
  const runtimeDefinitions = target?.parameterDefinitions ?? [];
  const maxTimeout = target?.maxTimeoutSeconds ?? 3600;
  const timeout = Math.min(Number(seconds), maxTimeout);
  const maxConcurrency = target?.maxConcurrency;
  const readModels = useCallback((signal: AbortSignal) => models.getSettings(projectId, signal), [projectId]);
  const modelSettings = useInsightRead(readModels, preset === 'trigger');
  const readReferenceDatasets = useCallback(async (signal: AbortSignal) => {
    const first = await evaluation.list(projectId, undefined, signal);
    const items = [...first.items];
    const seen = new Set<string>();
    let cursor = first.nextCursor;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const page = await evaluation.list(projectId, cursor, signal);
      items.push(...page.items);
      cursor = page.nextCursor;
    }
    return items;
  }, [projectId]);
  const referenceDatasets = useInsightRead(readReferenceDatasets, step === 3 && preset === 'use-case' && source === 'existing');
  const abExisting = preset === 'skill-ab' && source === 'existing';
  const needsTarget = !isBenchmark && (source === 'generate' || abExisting);
  const editReferences = source === 'existing' && preset === 'use-case';
  const linkedCases = editReferences
    ? datasetId ? allCases.filter(item => mappings.has(item.id))
      : [...mappings.keys()].map(id => ({ id, input: id, expectedOutput: '' }))
    : [];
  const caseCount = editReferences ? linkedCases.length : abExisting ? traces.length : cases.length;
  const disabled = (benchmark.checking && !benchmark.error) || save.busy || start.busy || draftTrigger.busy || saveTrigger.busy;
  const comparisonReady = preset !== 'skill-ab' || (groups.control !== groups.skill &&
    (groups.skill === null || catalog.versions.includes(groups.skill)));
  const readTraceCases = useCallback(async (signal: AbortSignal) => {
    const rows: { id: string; input: string; expectedOutput: string }[] = [];
    for (const { traceId, revision } of traces) {
      const trace = await observation.detail(projectId, traceId, signal);
      if (trace.revision !== revision || trace.indexing) {
        throw new Error(t('skillWorkbench.workbenchExperiments.traceRevisionChanged'));
      }
      const root = trace.spans.find(item => item.spanId === trace.rootSpanId);
      const input = root?.attributes.input ?? root?.attributes.query ??
        trace.spans.find(item => item.attributes.role === 'user')?.attributes.content;
      const assistant = trace.spans.findLast(item => item.attributes.role === 'assistant' && experimentSpanOutput(item) != null);
      rows.push({ id: traceId, input: textValue(input), expectedOutput: textValue((root && experimentSpanOutput(root)) ??
        (assistant && experimentSpanOutput(assistant))) });
    }
    return rows;
  }, [projectId, traces, t]);
  const traceCases = useInsightRead(readTraceCases, abExisting && step >= 3);
  const referenceRows = abExisting ? traceCases?.data ?? [] : preset === 'trigger' ? cases.map(item => ({
    ...item, expectedOutput: t(item.values.should_trigger
      ? 'skillWorkbench.workbenchExperiments.shouldTrigger' : 'skillWorkbench.workbenchExperiments.shouldNotTrigger'),
  })) : editReferences ? linkedCases : cases;
  const triggerLabels = preset === 'trigger' ? dataset?.cases.map(item => item.values.should_trigger) : undefined;
  const invalidTriggerDataset = triggerLabels && (!triggerLabels.includes(true) || !triggerLabels.includes(false) ||
    triggerLabels.some(label => typeof label !== 'boolean'));
  const invalidTriggerSelection = preset === 'trigger' && (!cases.some(item => item.values.should_trigger === true) ||
    !cases.some(item => item.values.should_trigger === false));
  const hasAgent = Boolean(selectedAgent || (!isBenchmark && (eligibleTargets.length || preset === 'trigger')));
  const designReady = hasAgent && (!datasetId || Boolean(dataset)) && comparisonReady && (abExisting || (editReferences && !datasetId) || Boolean(dataset)) &&
    (preset !== 'trigger' || Boolean(triggerLabels && !invalidTriggerDataset && !triggerEdits));
  const executionReady = isBenchmark ? benchmark.validExecution : !needsTarget || Boolean(target && (preset !== 'trigger' || runtimeModel) &&
    Number.isInteger(Number(seconds)) && timeout >= 30 && Number(seconds) <= maxTimeout &&
    Number.isInteger(Number(concurrency)) && Number(concurrency) >= 1 && (!maxConcurrency || Number(concurrency) <= maxConcurrency));
  const traceReady = caseCount > 0 && (!editReferences || caseCount <= experimentTraceSelectionLimit) && !invalidTriggerSelection && executionReady;
  const referencesReady = !abExisting || referenceRows.length === traces.length &&
    referenceRows.every(item => item.input.trim() && item.expectedOutput.trim());
  const stepReady = [designReady, traceReady, referencesReady];
  const firstIncomplete = stepReady.findIndex(ready => !ready);
  const availableThrough = Math.min(visited, firstIncomplete < 0 ? experimentSteps.length : firstIncomplete + 1);
  const nextReady = stepReady[step - 1];
  const evaluationContext = evaluatorSelectionContext({
    mode: editReferences ? watchMode ? 'watch' : 'score_only' : 'execute_then_score',
    allowTrajectory: false, datasetKind: dataset?.datasetKind, cases: referenceRows, mappings,
  });

  const evaluatorBlocked = editReferences && (!evaluatorResult?.data ||
    Boolean(selectedEvaluatorIssue(evaluatorCards, chosenEvaluators, evaluationContext)));

  function move(next: number) {
    setProblem('');
    setStep(next);
    setVisited(previous => Math.max(previous, next));
  }

  function advance() {
    if (!nextReady || (step === 2 && isBenchmark && !benchmark.continueAfterPreparation())) return;
    move(step + 1);
  }

  function chooseDataset(id: string) {
    if (preset !== 'trigger') setRefs([]);
    benchmark.resetDataset();
    setVisited(1);
    setDatasetId(id);
    if (!id && preset === 'use-case') setSource('existing');
    setTriggerEdits(undefined);
    setTriggerExpanded(false);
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

  return <form noValidate className="min-w-0" onSubmit={event => {
    event.preventDefault();
    if (created || disabled) return;
    if (step < experimentSteps.length) {
      advance();
      return;
    }
    if (!designReady || !traceReady || !referencesReady) return;
    if (isBenchmark) {
      if (!dataset) return;
      const title = experimentName.trim() || [name, 'v' + version, dataset.name].join(' · ').slice(0, 120);
      let plan;
      try {
        plan = benchmark.makePlan(refs);
      } catch (failure) {
        setProblem(errorMessage(failure));
        return;
      }
      const input = { name: title, plan };
      setProblem('');
      void save.run(JSON.stringify(input), async (signal, key) => {
        const saved = await evaluation.createExperiment(projectId, input, key, signal);
        if (signal.aborted) return;
        const next: CreatedWorkbenchExperiment = {
          experiment: { id: saved.id, name: saved.name, status: saved.state, preset, traceSource: 'generate',
            caseCount: cases.length, createdAt: saved.createdAt },
          selectedCaseIds: cases.map(item => item.id),
        };
        setCreated(next);
        startCreated(next);
      });
      return;
    }
    if (evaluatorBlocked || !chosenEvaluators.length) return;
    const executionFields = event.currentTarget.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-workbench-step="4"] input, [data-workbench-step="4"] select');
    if (Array.from(executionFields).some(field => !field.reportValidity())) return;
    setProblem('');
    const data = new FormData(event.currentTarget);
    const caseIds = (editReferences ? linkedCases : cases).map(item => item.id);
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
      name: experimentName.trim() || undefined,
      evaluators: chosenEvaluators.map(({ key, version: evaluatorVersion }) => ({ key, version: evaluatorVersion })),
      ...(preset === 'skill-ab' ? { ...(groups.skill !== null ? { compareVersion: groups.skill } : {}), versionAEnabled: aEnabled, versionBEnabled: bEnabled } : {}),
    };
    const execution = {
      executionTarget: targetKey, model: runtimeModel || undefined, agentOptions,
      agentTimeoutSeconds: timeout, executionConcurrency: Number(concurrency),
    };
    if (!executionReady) return;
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
    <div className="flex items-center gap-2.5 pb-3 pt-0.5">
      <Button type="button" variant="ghost" size="sm" className="h-[26px] px-2.5 text-[11.5px]" onClick={close}>
        {t('skillWorkbench.workbenchExperiments.wizardBack')}
      </Button>
      <div className="min-w-0">
        <h2 className="text-base font-extrabold tracking-tight">{t('skillWorkbench.workbenchExperiments.wizardTitle')}</h2>
        <p className="mt-0.5 break-words text-[11px] text-foreground-muted">{t('skillWorkbench.workbenchExperiments.wizardSkill',
          { name: preset === 'use-case' ? name + ' · v' + version : name })}</p>
        {seed && <p className="mt-0.5 break-words text-[11px] text-foreground-muted">{t('skillWorkbench.workbenchExperiments.reusedSettingsFrom', { source: seed.source })}</p>}
      </div>
      <span className="ml-auto shrink-0 rounded-md bg-primary-subtle px-2 py-1 text-[11px] font-semibold text-primary">{presets(t)[preset]}</span>
    </div>
    <ExperimentStepper currentStep={step} benchmark={isBenchmark} availableThrough={isBenchmark ? Math.min(step, availableThrough) : availableThrough}
      disabled={disabled || Boolean(created)} traceSourceLabel={isBenchmark ? undefined : t(traceSourceStep)}
      summaries={[
        [experimentName, datasetOption?.name].filter(Boolean).join(' · '),
        t(source === 'generate' ? 'skillWorkbench.workbenchExperiments.generateTraceCount' : 'skillWorkbench.workbenchExperiments.existingTraceCount', { count: caseCount }),
        referenceRows.length ? evaluationContext.referenceCount + ' / ' + referenceRows.length : '—',
        t('evaluation.experimentParity.selectedEvaluators', { count: isBenchmark ? 1 + refs.length : chosenEvaluators.length }),
      ]} onNavigate={move} />
    <fieldset className="min-w-0 rounded-xl border border-border bg-card px-[15px] py-[13px]" disabled={disabled || Boolean(created)}>
      <fieldset className="space-y-4" hidden={step !== 1} data-workbench-step="1">
        <div className={designGrid}>
          <label className="block">
            <span className={wizardLabel}>{t('skillWorkbench.workbenchExperiments.experimentName')}</span>
            <Input className="h-[34px]" name="name" maxLength={120} value={experimentName}
              onChange={event => setExperimentName(event.target.value)} placeholder={t('evaluation.experimentParity.namePlaceholder')} />
          </label>
          {preset === 'trigger' ? <div>
            <span className={wizardLabel}>{t('skillWorkbench.workbenchExperiments.executionMode')}</span>
            <div className="flex h-[34px] items-center rounded-lg border border-input-border bg-background-secondary px-2.5 text-[13px]">
              {t('skillWorkbench.workbenchExperiments.triggerModelExecution')}
            </div>
          </div> : <div>
            <label className="block">
              <span className={wizardLabel}>{t('evaluation.experimentForm.requiredAgent')}</span>
              <select className={selectClass} value={selectedAgent ? agentId : ''} onChange={event => {
                setAgentChoice(deviceAgents.get(event.target.value));
                benchmark.resetPreparation();
                setDestination('');
                setModel('');
                setMappings(new Map());
                setTraces([]);
                setVisited(1);
              }}>
                <option value="">{t('evaluation.experimentForm.chooseAgent')}</option>
                {[...deviceAgents].map(([key, item]) => <option key={key} value={key}>{item.label} · {harnessLabels.get(item.harness) ?? item.harness}</option>)}
              </select>
            </label>
            <p className="mt-1 min-h-[2lh] text-[10.5px] text-foreground-muted">{isBenchmark
              ? benchmark.targetError || (!benchmark.targets ? t('common.loading') : t('skillWorkbench.workbenchExperiments.benchmarkAgentHelp'))
              : t('evaluation.experimentParity.agentHelp')}</p>
          </div>}
        </div>
        <div>
          <label htmlFor="workbench-experiment-dataset" className={wizardLabel}>{t(preset === 'use-case'
            ? 'evaluation.experimentForm.optionalDataset' : 'skillWorkbench.workbenchExperiments.evaluationDataset')}</label>
          <div className="flex flex-wrap items-center gap-2">
            <select id="workbench-experiment-dataset" className={selectClass + ' min-w-44 flex-1'} value={datasetId} onChange={event => chooseDataset(event.target.value)}>
              <option value="">{t(preset === 'use-case' ? 'evaluation.experimentForm.noDataset' : 'skillWorkbench.workbenchExperiments.selectEvaluationDataset')}</option>
              {datasets.filter(item => item.eligiblePresets.includes(preset)).map(item => <option key={item.id} value={item.id}>
                {item.name} · {item.caseCount} {t('skillWorkbench.workbenchExperiments.cases')}</option>)}
              {datasetId && datasetRevision && !datasetOption && <option value={datasetId}>{t('skillWorkbench.workbenchExperiments.originalExperimentDataset') + ' '}{datasetId}</option>}
            </select>
            {preset === 'trigger' && <Button type="button" className="h-[34px]" size="sm" variant="outline" onClick={() => void draftTrigger.run(modelConfigId, async (signal, key) => {
              const next = await api.generateTriggerDataset(projectId, name, modelConfigId || undefined, key, signal);
              if (signal.aborted) return;
              setGenerated(next);
              chooseDataset(next.id);
            })}>{t(draftTrigger.busy ? 'common.loading' : 'skillWorkbench.workbenchExperiments.generateTriggerDataset')}</Button>}
          </div>
          <div className={`mt-1 text-xs text-foreground-muted ${preset === 'use-case' ? 'min-h-[2lh]' : 'min-h-5'}`} aria-live="polite">
            {datasetId && !dataset
              ? <InsightReadState state={datasetResult} loading={t('skillWorkbench.workbenchExperiments.loadingEvaluationCases')} />
              : preset === 'skill-ab' || isBenchmark ? benchmarkDescription : preset === 'use-case' && t('skillWorkbench.workbenchExperiments.datasetHelp')}
          </div>
        </div>
        {preset === 'trigger' && <>
          {Boolean(modelSettings?.data?.configs.length) && <label className="block max-w-xs">
            <span className={wizardLabel}>{t('skillWorkbench.workbenchExperiments.modelForGeneratingTriggerCases')}</span>
            <select className={selectClass} value={modelConfigId} onChange={event => setModelConfigId(event.target.value)}>
              <option value="">{t('skillWorkbench.workbenchExperiments.currentProjectModel')}</option>
              {modelSettings?.data?.configs.map(config => <option value={config.id} key={config.id}>{config.name} · {config.model}</option>)}
            </select>
          </label>}
          {dataset && <section className="overflow-hidden rounded-[10px] border border-border text-xs">
            <div className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <b className="mr-auto">{dataset.name}</b>
              <span className="rounded bg-success-subtle px-2 py-1 text-success">
                {t('skillWorkbench.workbenchExperiments.triggerCaseTotal', { count: (triggerEdits ?? allCases).length })}
              </span>
              <Button type="button" size="sm" variant="ghost" className="h-7" aria-expanded={triggerExpanded}
                onClick={() => setTriggerExpanded(value => !value)}>
                {t(triggerExpanded ? 'skillWorkbench.workbenchExperiments.collapseTriggerCases' : 'skillWorkbench.workbenchExperiments.triggerCasePreview',
                  { count: (triggerEdits ?? allCases).length })}
              </Button>
            </div>
            {[true, false].map(label => {
              const items = (triggerEdits ?? allCases).filter(item => item.values.should_trigger === label);
              const labelText = t(label ? 'skillWorkbench.workbenchExperiments.shouldTrigger' : 'skillWorkbench.workbenchExperiments.shouldNotTrigger');
              return <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2 border-t border-border px-3 py-2.5" key={String(label)}>
                <b className={label ? 'text-success' : 'text-error'}>{labelText} · {items.length}</b>
                <span className="truncate">{items[0]?.input || '—'}</span>
              </div>;
            })}
            {triggerExpanded && <div className="space-y-3 border-t border-border bg-background-secondary px-3 py-2.5">
              <div className="flex items-center gap-2">
                <b>{t('evaluation.experimentAnalytics.caseDetails')}</b>
                <span className={'ml-auto ' + (triggerEdits ? 'text-warning' : 'text-success')}>
                  {t(triggerEdits ? 'skillWorkbench.workbenchExperiments.triggerUnsaved' : 'skillWorkbench.workbenchExperiments.triggerSaved')}
                </span>
              </div>
              {[true, false].map(label => <div key={String(label)} className="space-y-1.5">
                <b className={label ? 'text-success' : 'text-error'}>{t(label ? 'skillWorkbench.workbenchExperiments.shouldTrigger'
                  : 'skillWorkbench.workbenchExperiments.shouldNotTrigger')}</b>
                {(triggerEdits ?? allCases).filter(item => item.values.should_trigger === label).map(item =>
                  <div className="flex items-center gap-2" key={item.id}>
                    <Input className="h-[30px] min-w-0 flex-1" value={item.input} aria-label={t('evaluation.datasetWorkspace.input')}
                      onChange={event => setTriggerEdits((triggerEdits ?? allCases).map(row => row.id === item.id ? { ...row, input: event.target.value } : row))} />
                    <Button size="sm" variant="outline" type="button" className="h-[26px]" onClick={() => setTriggerEdits((triggerEdits ?? allCases).map(row =>
                      row.id === item.id ? { ...row, values: { ...row.values, should_trigger: !label } } : row))}>
                      {t(label ? 'skillWorkbench.workbenchExperiments.markAsShouldNotTrigger' : 'skillWorkbench.workbenchExperiments.markAsShouldTrigger')}
                    </Button>
                    <Button size="icon" variant="ghost" type="button" className="size-7" aria-label={t('common.delete')}
                      onClick={() => setTriggerEdits((triggerEdits ?? allCases).filter(row => row.id !== item.id))}><Trash2 size={13} /></Button>
                  </div>)}
              </div>)}
              <div className="flex items-center gap-2 border-t border-border pt-2">
                <Button size="sm" variant="outline" type="button" onClick={() => setTriggerEdits([...(triggerEdits ?? allCases), {
                  id: 'case-' + requestUuid(), input: '', expectedOutput: '', evaluationFocus: '', tags: [], trajectory: '', values: { should_trigger: true },
                }])}><Plus size={13} />{t('skillWorkbench.workbenchExperiments.addTriggerCase')}</Button>
                <Button size="sm" className="ml-auto" type="button" disabled={!triggerEdits || triggerEdits.some(item => !item.input.trim()) ||
                  ![true, false].every(label => triggerEdits.some(item => item.values.should_trigger === label))}
                  onClick={() => {
                    if (!triggerEdits) return;
                    const payload = { ...editableDataset(dataset), cases: triggerEdits };
                    void saveTrigger.run(JSON.stringify(payload), async (signal, key) => {
                      const saved = await evaluation.replace(projectId, dataset.id, dataset.revision, payload, key, signal);
                      if (signal.aborted) return;
                      setGenerated({ ...saved, datasetKind: 'ideal_output', eligiblePresets: ['trigger'] });
                      setTriggerEdits(undefined);
                      setIncluded(undefined);
                    });
                  }}>{t('skillWorkbench.workbenchExperiments.saveTriggerCaseChanges')}</Button>
              </div>
            </div>}
          </section>}
          {invalidTriggerDataset && <p role="alert" className="text-xs text-warning">
            {t('skillWorkbench.workbenchExperiments.theTriggerDatasetMustContainBothShouldTrigger')}
          </p>}
        </>}
        <div>
          <span className={wizardLabel}>{t('evaluation.experimentParity.experimentType')}</span>
          <span className="inline-flex rounded-lg border border-primary-subtle-border bg-primary-subtle px-3 py-1.5 text-xs font-semibold text-primary">
            {preset === 'skill-ab' ? presets(t)[preset] : t('evaluation.experimentParity.singleGroup')}
          </span>
        </div>
        {preset === 'skill-ab' && <div className={designGrid}>
          <label className="block">
            <span className={wizardLabel}>{t('evaluation.grayscaleEvaluation.aControl')}</span>
            <select className={selectClass} value={aEnabled ? 'current' : 'none'} onChange={event => {
              const enabled = event.target.value === 'current';
              const skill = enabled && groups.skill === version
                ? catalog.versions.find(item => item !== version) ?? null
                : !enabled && groups.skill === null ? version : groups.skill;
              setGroups({ control: enabled ? version : null, skill });
              benchmark.resetPreparation();
            }}>
              <option value="current">{t('skillWorkbench.workbenchExperiments.currentWorkVersion', { version })}</option>
              <option value="none">{t('skillWorkbench.workbenchExperiments.withoutSkill')}</option>
            </select>
          </label>
          <label className="block">
            <span className={wizardLabel}>{t('evaluation.grayscaleEvaluation.bTreatment')}</span>
            <select className={selectClass} value={groups.skill ?? 'none'} onChange={event => {
              setGroups({ ...groups, skill: event.target.value === 'none' ? null : Number(event.target.value) });
              benchmark.resetPreparation();
            }}>
              {groups.skill !== null && !catalog.versions.includes(groups.skill) &&
                <option disabled value={groups.skill}>{t('skillWorkbench.workbenchExperiments.selectVersion')}</option>}
              {aEnabled && <option value="none">{t('skillWorkbench.workbenchExperiments.withoutSkill')}</option>}
              {catalog.versions.filter(item => !aEnabled || item !== version).map(item => <option key={item} value={item}>
                {item === version ? t('skillWorkbench.workbenchExperiments.currentWorkVersion', { version: item }) : `v${item}`}
              </option>)}
            </select>
          </label>
        </div>}
        {!comparisonReady && <p className="text-xs text-warning">{t('skillWorkbench.workbenchExperiments.atLeastOneGroupMustUseASkill')}</p>}
      </fieldset>
      <fieldset className="space-y-3" hidden={step !== 2} data-workbench-step="2">
        {isBenchmark ? <>{benchmark.executionFields}{benchmark.preparationStatus}</> : <>
          <div>
            <h3 className={panelHeading}>{t('skillWorkbench.workbenchExperiments.chooseTraceSource')}</h3>
            <p className={panelHelp}>{t(source === 'generate'
              ? 'evaluation.experimentTraceSource.generateHelp' : 'evaluation.experimentTraceSource.chooseHelp')}</p>
            <div className="inline-flex gap-1 rounded-[10px] border border-border p-1">
              {(['existing', 'generate'] as const).filter(value => value !== 'existing' || preset !== 'trigger').map(value =>
                <Button key={value} type="button" size="sm" className="h-[30px]" variant={source === value ? 'default' : 'ghost'}
                  aria-pressed={source === value} disabled={value === 'generate' && !dataset}
                  onClick={() => {
                    if (value === source) return;
                    setSource(value);
                    setWatchMode(false);
                    setMappings(new Map());
                    setTraces([]);
                  }}>
                  {t(value === 'existing' ? 'evaluation.experimentTraceSource.choose' : 'skillWorkbench.workbenchExperiments.generateTrace')}
                </Button>)}
            </div>
          </div>
          {preset === 'skill-ab' && <p className="rounded-lg bg-primary-subtle px-3 py-2 text-[11.5px] text-foreground-secondary">
            <b className="text-primary">{t('skillWorkbench.workbenchExperiments.versionComparison')}</b>{' '}
            {t('skillWorkbench.workbenchExperiments.comparisonTraceHelp')}
          </p>}
          {needsTarget && !target && <p className="rounded-[10px] border border-dashed border-border p-4 text-xs text-foreground-secondary" role="status">
            {t(preset === 'trigger' ? 'skillWorkbench.workbenchExperiments.noTriggerModel' : 'skillWorkbench.workbenchExperiments.noSkillDevice')}
          </p>}
          {needsTarget && target && <div className={executionGrid}>
            {preset !== 'trigger' && <label className="block">
              <span className={wizardLabel}>{t('skillWorkbench.workbenchExperiments.runHost')}</span>
              <select className={selectClass} required value={targetKey} onChange={event => {
                const next = targets.find(item => item.key === event.target.value);
                setDestination(event.target.value);
                setModel('');
                if (next?.maxTimeoutSeconds && Number(seconds) > next.maxTimeoutSeconds) setSeconds(String(next.maxTimeoutSeconds));
                if (next?.maxConcurrency && Number(concurrency) > next.maxConcurrency) setConcurrency(String(next.maxConcurrency));
              }}>
                {targets.map(item => <option key={item.key} value={item.key}>
                  {item.hostname ? [item.hostname, harnessLabels.get(item.platform) ?? item.platform, item.agent].filter(Boolean).join(' · ') : item.key + ' · ' + item.platform}
                </option>)}
              </select>
            </label>}
            <label className="block">
              <span className={wizardLabel}>{t('skillWorkbench.workbenchExperiments.agentRuntimeModel')}</span>
              <select name="model" className={selectClass} value={runtimeModel} required={preset === 'trigger'} onChange={event => setModel(event.target.value)}>
                <option value="">{t(preset === 'trigger' ? 'skillWorkbench.workbenchExperiments.selectModel'
                  : 'skillWorkbench.workbenchExperiments.useTheExecutionTargetSDefaultModel')}</option>
                {target.models.map(id => {
                  const config = preset === 'trigger' && modelSettings?.data?.configs.find(item => item.id === id);
                  return <option key={id} value={id}>{config ? config.name + ' · ' + config.model : id}</option>;
                })}
              </select>
            </label>
            <label className="block">
              <span className={wizardLabel}>{t('skillWorkbench.workbenchExperiments.executionConcurrency')}</span>
              <Input className="h-[34px]" name="concurrency" type="number" min={1} max={maxConcurrency} step={1} required
                readOnly={maxConcurrency === 1} value={concurrency} onChange={event => setConcurrency(event.target.value)} />
            </label>
            <label className="block">
              <span className={wizardLabel}>{t('skillWorkbench.workbenchExperiments.executionTimeoutPerAttemptSeconds')}</span>
              <Input className="h-[34px]" name="timeout" type="number" min={30} max={maxTimeout} step={1} required
                value={seconds} onChange={event => setSeconds(event.target.value)} />
            </label>
          </div>}
          {needsTarget && runtimeDefinitions.length > 0 &&
            <WorkbenchAgentOptions key={targetKey} definitions={runtimeDefinitions} saved={executionSeed?.executionTarget === targetKey ? executionSeed.agentOptions : undefined} />}
        </>}
        {source === 'generate' && dataset && <ExperimentExecutionCases key={dataset.digest}
          cases={allCases} benchmark={dataset.benchmark} selected={selectedIds} reliability={false} onChange={change => {
            const next = typeof change === 'function' ? change(selectedIds) : change;
            if (isBenchmark) benchmark.resetPreparation();
            setIncluded([...next]);
          }}
          renderCaseMeta={preset === 'trigger' ? item => <span className="text-[11px] text-foreground-muted">
            {t(item.values.should_trigger ? 'skillWorkbench.workbenchExperiments.shouldTrigger' : 'skillWorkbench.workbenchExperiments.shouldNotTrigger')}
          </span> : undefined} />}
        {step === 2 && source === 'existing' && <>
          {preset === 'use-case' && <label className="flex gap-2 rounded-[11px] border border-border px-3 py-2.5 text-xs">
            <input type="checkbox" className="accent-primary" checked={watchMode} onChange={event => setWatchMode(event.target.checked)} />
            {t('skillWorkbench.workbenchExperiments.evaluateMatchingTracesAsTheyArrive')}
          </label>}
          <WorkbenchTraceSetup key={JSON.stringify([preset, datasetDigest, agentId])}
            projectId={projectId} agent={{ agentName: selectedAgent?.name ?? '', agentHarness: selectedAgent?.harness, traceAgentName: selectedAgent?.traceAgentName }}
            cases={editReferences ? dataset?.cases : undefined} ab={abExisting} watch={watchMode}
            selectedTraces={traces} selectedEvidence={mappings} onTraces={setTraces} onEvidence={(caseId, evidence) => setMappings(value => {
              const next = new Map(value);
              if (evidence) next.set(caseId, evidence);
              else next.delete(caseId);
              return next;
            })} />
        </>}
        {editReferences && caseCount > experimentTraceSelectionLimit && <p role="alert" className="text-xs text-error">
          {t('evaluation.experimentForm.tooManyTraces')}
        </p>}
        {invalidTriggerSelection && <p role="alert" className="text-xs text-error">
          {t('skillWorkbench.workbenchExperiments.theTriggerDatasetMustContainBothShouldTrigger')}
        </p>}
      </fieldset>
      <fieldset className="space-y-3" hidden={step !== 3} data-workbench-step="3">
        {step === 3 && (editReferences
          ? <TraceExpectedAnswers projectId={projectId} name={experimentName} agentName={selectedAgent?.name ?? ''}
            dataset={dataset} cases={referenceRows} datasets={referenceDatasets?.data ?? []}
            loadingDatasets={!referenceDatasets} onLoadDatasets={() => {}} mappings={mappings}
            onApply={updates => setMappings(previous => new Map([...previous, ...updates]))} />
          : <>
            {abExisting && <InsightReadState state={traceCases} loading={t('skillWorkbench.workbenchTraceSetup.loadingTraces')} />}
            {(!abExisting || traceCases?.data) && <DatasetExpectedAnswers cases={referenceRows} dataset={abExisting ? undefined : dataset}
              comparison={abExisting} />}
          </>)}
      </fieldset>
      <fieldset className="space-y-3" hidden={step !== 4} data-workbench-step="4">
        {step === 4 && editReferences && <InsightReadState state={evaluatorResult} loading={t('common.loading')} />}
        {step === 4 && isBenchmark && dataset && <>
          {benchmark.supportsAdditional && <InsightReadState state={evaluatorResult} loading={t('common.loading')} />}
          {benchmark.customError && <p role="alert" className="text-xs text-error">{benchmark.customError}</p>}
          <ExperimentEvaluatorPicker official={benchmark.official} selected={refs} onChange={setRefs}
            evaluators={benchmark.supportsAdditional ? benchmark.evaluatorOptions : []}
            names={new Map(benchmark.customOptions?.map(item => [item.key, item.name]))}
            summary={[
              [t('evaluation.experimentList.agent'), selectedAgent?.name ?? '—'],
              [t('skillWorkbench.workbenchExperiments.evaluationDataset'), dataset.name],
              [t('evaluation.experimentParity.hostAndModel'), [benchmark.target?.name, benchmark.model].join(' / ')],
              [presets(t)[preset], preset === 'skill-ab' ? name + ' · ' + benchmarkDescription : benchmarkDescription],
            ]} />
        </>}
        {step === 4 && !isBenchmark && <ExperimentEvaluatorPicker evaluators={evaluatorCards} selected={refs} onChange={setRefs} context={evaluationContext}
          summary={[
            [t('skillWorkbench.workbenchExperiments.experimentName'), experimentName || '—'],
            [t('evaluation.experimentList.agent'), target?.agent || selectedAgent?.name || (preset === 'trigger' ? t('skillWorkbench.workbenchExperiments.triggerModelExecution') : '—')],
            [t('skillWorkbench.workbenchExperiments.evaluationDataset'), abExisting ? '—' : datasetOption?.name || '—'],
            [t(traceSourceStep), t(source === 'generate' ? 'skillWorkbench.workbenchExperiments.generateTraceCount'
              : 'skillWorkbench.workbenchExperiments.existingTraceCount', { count: caseCount })],
            [t('evaluation.experimentWizard.expectedAnswers'), evaluationContext.referenceCount + ' / ' + referenceRows.length],
            ...(needsTarget && target ? [
              [t('evaluation.experimentParity.hostAndModel'), [target.hostname, runtimeModel || t('skillWorkbench.workbenchExperiments.useTheExecutionTargetSDefaultModel')].filter(Boolean).join(' / ')] as [string, string],
              [t('skillWorkbench.workbenchExperiments.executionConcurrency'), concurrency] as [string, string],
              [t('skillWorkbench.workbenchExperiments.executionTimeoutPerAttemptSeconds'), seconds] as [string, string],
            ] : []),
          ]} />}
        {!isBenchmark && evaluatorOptionsSupported && <WorkbenchEvaluatorOptions key={preset} evaluators={chosenEvaluators}
          configs={draft?.evaluatorConfigs} execution={draft?.evaluatorExecutionConfig} />}
      </fieldset>
      <div className="mt-3.5 flex flex-wrap justify-end gap-2 border-t border-border pt-3">
        {step > 1 && <Button type="button" size="sm" variant="ghost" onClick={() => move(step - 1)}>{t('evaluation.experimentWizard.previous')}</Button>}
        {step < experimentSteps.length ? <Button key="next-step" type="button" size="sm" disabled={!nextReady} onClick={event => {
          event.preventDefault();
          advance();
        }}>
          {t('evaluation.experimentWizard.advance', { step: t(step === 1 ? isBenchmark ? 'evaluation.experimentWizard.configureAnswer' : traceSourceStep : 'evaluation.experimentWizard.' + experimentSteps[step]) })}
        </Button> : <Button key="start-experiment" type="submit" size="sm" disabled={!executionReady || (!isBenchmark && (!chosenEvaluators.length || evaluatorBlocked))}>
          {save.busy ? t('skillWorkbench.workbenchExperiments.creating') : t('skillWorkbench.workbenchExperiments.createAndStartExperiment')}
        </Button>}
      </div>
    </fieldset>
    {start.busy && !created?.grayscaleTaskId && (!isBenchmark || refs.length > 0) &&
      <p role="status" className="text-sm text-foreground-muted">{t('evaluation.verifier.preparing')}</p>}
    {created && <div className="flex flex-wrap items-center gap-2 text-sm">
      <Button type="button" size="sm" variant="ghost" disabled={start.busy} onClick={() => onCreated(created)}>
        {t('skillWorkbench.workbenchExperiments.viewTheCreatedExperiment')}
      </Button>
      <Button type="button" size="sm" variant="outline" disabled={start.busy} onClick={() => startCreated(created)}>
        {start.busy ? t('skillWorkbench.workbenchExperiments.starting') : t('skillWorkbench.workbenchExperiments.retryStart')}
      </Button>
      {!start.busy && <Button type="button" size="sm" variant="ghost" onClick={() => { onChanged(); close(); }}>{t('skillWorkbench.workbenchExperiments.backToExperiments')}</Button>}
    </div>}
    {isBenchmark && benchmark.error && <p role="alert" className="text-sm text-error">{benchmark.error}</p>}
    {(problem || save.error || start.error || draftTrigger.error || saveTrigger.error) && <p role="alert" className="break-words text-sm text-error">
      {problem || save.error || start.error || draftTrigger.error || saveTrigger.error}
    </p>}
  </form>;
}

function WorkbenchExperimentRow({ projectId, asset, item, onOpen, onReuse, onRenamed, onChanged }: {
  projectId: string;
  asset: WorkbenchAsset;
  item: WorkbenchExperiment;
  onOpen(item: WorkbenchExperiment): void;
  onReuse(preset: WorkbenchPreset, seed: ExperimentSeed): void;
  onRenamed(): void;
  onChanged(): void;
}) {
  const { t, localeTag } = useI18n();
  const action = useEvaluationMutation();
  const isBenchmark = isNativeBenchmarkExperiment(item.id);
  function edit() {
    void action.run('reuse', async signal => {
      if (isBenchmark) {
        const plan = await api.reusableBenchmarkPlan(projectId, asset, item, signal);
        if (!signal.aborted) onReuse(plan.agentSkill?.compare ? 'skill-ab' : 'use-case', { source: item.name, benchmark: plan });
      } else {
        const { reusableDraft } = await api.experiments(projectId, asset, signal, item.id);
        if (!reusableDraft) throw createUiError('skillWorkbench.workbenchExperiments.configurationUnavailable');
        if (!signal.aborted) onReuse(reusableDraft.preset, { source: item.name, draft: reusableDraft });
      }
    });
  }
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
      <ExperimentListActions projectId={projectId} id={item.id} status={item.status} benchmark={isBenchmark}
        operation={action} onChanged={onChanged} canReuse={item.preset !== 'retest'} onReuse={edit}
        onCreated={id => onOpen({ ...item, id, grayscaleTaskId: undefined })} />
    </td>
  </tr>;
}

export function WorkbenchExperiments({ projectId, name, version, sessionId, onChanged }: WorkbenchAsset & {
  projectId: string;
  onChanged?: () => void;
}) {
  const { t } = useI18n();
  const [setup, setSetup] = useState<{ preset: WorkbenchPreset; seed?: ExperimentSeed }>();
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
    if (!result || setup || selected || !catalog?.experiments.some(item => item.status === 'queued' || item.status === 'running')) return;
    const timer = window.setTimeout(refresh, 2500);
    return () => window.clearTimeout(timer);
  }, [catalog, refresh, result, selected, setup]);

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
    {(!catalog || result?.error !== undefined) &&
      <InsightReadState state={result} loading={t('skillWorkbench.workbenchExperiments.loadingExperimentsAndDatasets')} />}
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
            <table className="w-full min-w-[660px] table-auto text-left text-xs">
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
                onReuse={(preset, seed) => setSetup({ preset, seed })}
                onRenamed={refresh} onChanged={() => { refresh(); onChanged?.(); }} />)}</tbody>
            </table>
          </div>}
      </section>
    </>}
  </section>;
}

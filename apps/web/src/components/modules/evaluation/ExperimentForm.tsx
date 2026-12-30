'use client';
import { experimentTeamCapacity, validateTeamChecks, teamAssetHint } from '@/lib/modules/evaluation/experiment-score';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';

import { datasetDetailHref } from '@/lib/modules/evaluation/dataset-presentation';
import { readExperimentDatasetVersion } from '@/lib/api/modules/evaluation/evaluation-details';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AgentVersionRegistration } from '@/components/modules/observation/AgentEvaluationVersions';
import { ExperimentAdvancedTarget } from './ExperimentAdvancedTarget';
import { experimentTracePeriod, type ExperimentTraceFilters } from '@/lib/modules/evaluation/experiment-trace-source';
import { ExperimentTraceSelection, type ExperimentTraceChoice } from './ExperimentTraceSelection';
import { ExperimentExecutionCases } from './ExperimentExecutionCases';
import { createEvaluationRequests, mergeExperimentAgents, type DeviceSelection, type ExperimentAgent } from '@/lib/api/modules/evaluation/evaluation-requests';
import { ExperimentStepper } from './ExperimentStepper';
import { ExperimentEvaluatorPicker, ExperimentEvaluatorSettings, selectedRunOverrides, supportsAttempts, type AttemptSettings } from './ExperimentEvaluatorPicker';
import { useBenchmarkExperiment } from './BenchmarkExperimentForm';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { ordinaryExecutionLimits, legacyExecutionTimeoutSeconds } from '@/lib/api/modules/evaluation/evaluation';
import { datasetExecutionIssue, experimentAgentChoices, experimentRunModes, isEnterpriseExperimentTarget, experimentAgentKey, type ExperimentTraceAgent, findExperimentDevice,
  isOpenCodeRuntime, matchExperimentAgent, supportsDatasetExecution } from '@/lib/modules/evaluation/experiment-agent-choices';
import { ExperimentAssetCreator, SkillChoice, type DatasetSource } from './ExperimentAssetCreator';
import { DatasetCards, FlowOption, ExperimentConfirmation, sectionTitle, sidePane, splitPane } from './ExperimentFlow';
import { ExperimentEvaluatorCreator } from './CustomEvaluatorWorkspace';
import { evaluatorLabels } from './EvaluatorCatalog';
import { executionLimits, sourceAgent } from '@/lib/modules/evaluation/experiment-flow';
import { useExperimentSkill } from './useExperimentSkill';
import { TraceExpectedAnswers } from './ExperimentExpectedAnswers';
import { useInsightRead } from '../../shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { createEvaluationClient } from '@/lib/api/modules/evaluation/evaluation';
import { openEvaluatorCatalogueChannel } from '@/lib/api/modules/evaluation/custom-evaluators';
import { createBenchmarkClient, type BenchmarkCatalogItem, type ReliabilityCatalog } from '@/lib/api/modules/evaluation/benchmark';
import { ReliabilityClassPicker } from './ReliabilityClassPicker';
import { reliabilityClassConditions, reliabilityClassLabel, reliabilityConditionLabel, reliabilitySlots } from '@/lib/modules/evaluation/harbor-reliability';
import {
  createAgentEvaluationVersionApi, type AgentEvaluationVersion, type AgentEvaluationVersionRef,
} from '@/lib/api/modules/evaluation/agent-evaluation-versions';
import type {
  DatasetSummary, DatasetVersion, EvaluatorDescriptor, EvaluatorRef, EvaluatorRunSettings,
  ExecutionLimits, ExecutionTarget, Experiment, ExperimentDraft, ExperimentEvidence, ExperimentPlan,
} from '@/lib/api/modules/evaluation/evaluation';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { errorMessage } from '@/lib/shared/errors/api-request';
import type { TraceDetail } from '@/lib/api/modules/observation/observation';
import type { TraceRun } from '@/lib/api/modules/observation/trace-operations';
import { defaultExperimentName, initialWatchEvidence, selectedTraceSource, traceRowAgent, watchTraceSource } from '@/lib/modules/evaluation/experiment-automatic';
import { evaluatorSelectionContext, refreshExperimentEvaluators, selectedEvaluatorIssue } from '@/lib/modules/evaluation/experiment-evaluator-selection';
import { experimentSpanOutput as outputOf } from '@/lib/modules/evaluation/experiment-reference-import';
import { useI18n } from '@/i18n/provider';

const api = createEvaluationClient();
const benchmark = createBenchmarkClient();
const observation = createObservationClient();
const requests = createEvaluationRequests();
const agentVersionsApi = createAgentEvaluationVersionApi();
const wizardField: React.CSSProperties = {
  width: '100%', height: 34, padding: '0 10px', fontSize: 13, borderRadius: 8,
  border: '1px solid var(--input-border)', background: 'var(--input-bg)', color: 'var(--foreground)',
};
const wizardLabel: React.CSSProperties = {
  display: 'block', fontSize: 10.5, fontWeight: 700, color: 'var(--foreground-muted)',
  textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 7,
};
type ExperimentMode = 'score_only' | 'execute_then_score' | 'watch';
const maxExperimentCases = 100;
const k = 'evaluation.flow.';
const nativeWatchEvaluators: EvaluatorDescriptor[] = [
  { key: 'preset-agent-trace-quality', version: '1.0.0', required: ['trajectory'] },
  { key: 'preset-agent-task-completion', version: '1.0.0', required: ['trajectory'] },
];

export function preferredOutput(trace: TraceDetail, executionSpanId?: string) {
  const root = trace.spans.find(span => span.spanId === trace.rootSpanId);
  if (root && outputOf(root) != null) return root;
  if (executionSpanId) return;
  return trace.spans.findLast(span => span.attributes.role === 'assistant' && outputOf(span) != null) ??
    trace.spans.findLast(span => span.attributes.role !== 'tool' && outputOf(span) != null);
}

export function TraceCaseBindings({ projectId, cases, traces, mappings, onChange }: {
  projectId: string;
  cases: readonly Pick<DatasetVersion['cases'][number], 'id' | 'input'>[];
  traces: ExperimentTraceChoice[];
  mappings: ReadonlyMap<string, ExperimentEvidence>;
  onChange: (id: string, evidence?: ExperimentEvidence) => void;
}) {
  const { t } = useI18n();
  return <div className="space-y-2">
    <h3 className="text-sm font-medium">{t('evaluation.experimentForm.casesAndTraceOutputs')}</h3>
    <p className="text-xs text-foreground-muted">{t('evaluation.experimentForm.linkToCasesScoringUsesThe')}</p>
    <ul className="space-y-2">{cases.map(item => <SpanPicker key={item.id} projectId={projectId} item={item}
      traces={traces} initial={mappings.get(item.id)} onChange={value => onChange(item.id, value)} />)}</ul>
  </div>;
}

export function SpanPicker({ projectId, item, traces, onChange, initial }: {
  projectId: string;
  item: Pick<DatasetVersion['cases'][number], 'id' | 'input'>;
  traces: ExperimentTraceChoice[];
  onChange: (evidence?: ExperimentEvidence) => void;
  initial?: ExperimentEvidence;
}) {
  const { t } = useI18n();
  const [executionId, setExecutionId] = useState(initial?.executionSpanId ? initial.traceId + ':' + initial.executionSpanId : initial?.traceId ?? '');
  const [traceId, executionSpanId] = executionId.split(':');
  const [detail, setDetail] = useState<TraceDetail>();
  const [spanId, setSpanId] = useState(initial?.spanId ?? '');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const traceInputId = useId();
  const spanInputId = useId();

  useEffect(() => {
    if (!traceId) return;
    const active = new AbortController();
    setLoading(true);
    observation.detail(projectId, traceId, active.signal, executionSpanId).then(value => {
      if (!active.signal.aborted) setDetail(value);
    }).catch(failure => {
      if (!active.signal.aborted) setError(errorMessage(failure));
    }).finally(() => {
      if (!active.signal.aborted) setLoading(false);
    });
    return () => active.abort();
  }, [projectId, traceId, executionSpanId]);

  const spans = detail?.traceId === traceId
    ? detail.spans.filter(span => outputOf(span) !== null && outputOf(span) !== undefined)
    : [];
  const selected = spans.find(span => span.spanId === spanId);
  const preview = selected ? JSON.stringify(outputOf(selected), null, 2) : undefined;

  return (
    <li className="space-y-2 rounded-md border border-border p-3">
      {(item.input || item.id) && <p className="break-words text-sm font-medium">{item.input || item.id}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 text-sm">
          <label htmlFor={traceInputId}>{t(k+'trace')}</label>
          <ChoiceSelect label={t(k+'trace')} id={traceInputId} className="w-full" value={executionId} onValueChange={id => {
            setExecutionId(id);
            setDetail(undefined);
            setSpanId('');
            setError('');
            setLoading(Boolean(id));
            onChange();
          }}>
            <option value="">{t('evaluation.experimentForm.noTrace')}</option>
            {executionId && !traces.some(trace => (trace.executionId ?? trace.traceId) === executionId) &&
              <option value={executionId}>{executionId}</option>}
            {traces.map(trace => <option key={trace.executionId ?? trace.traceId} value={trace.executionId ?? trace.traceId}>{trace.name} · {trace.executionId ?? trace.traceId}</option>)}
          </ChoiceSelect>
        </div>
        <div className="space-y-1 text-sm">
          <label htmlFor={spanInputId}>{t('evaluation.experimentForm.outputSpan')}</label>
          <ChoiceSelect label={t('evaluation.experimentForm.outputSpan')} id={spanInputId} className="w-full" value={spanId} disabled={!spans.length} onValueChange={id => {
            setSpanId(id);
            onChange(id && detail ? { caseId: item.id || executionId, traceId, revision: detail.revision, spanId: id, ...(executionSpanId && { executionSpanId }) } : undefined);
          }}>
            <option value="">{loading ? t('evaluation.experimentForm.loading') : t('evaluation.experimentForm.selectAnOutput')}</option>
            {spans.map(span => <option key={span.spanId} value={span.spanId}>{span.name} · {span.spanId}</option>)}
          </ChoiceSelect>
        </div>
      </div>
      {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
      {detail && !spans.length && <p className="text-xs text-foreground-muted">{t('evaluation.experimentForm.thisTraceHasNoOutputSpans')}</p>}
      {preview !== undefined && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-background-secondary p-2 text-xs">{preview}</pre>}
    </li>
  );
}


export function ExperimentForm({ projectId, initialDataset, initialSkill, source }: {
  projectId: string;
  initialDataset?: { id: string; revision?: string };
  source?: Experiment;
  initialSkill?: {name:string;version:number};
}) {
  const { t } = useI18n();
  const router = useRouter();
  const plan = source?.plan;
  const initialWatch = plan?.mode === 'score_only' ? plan.watch : undefined;
  const initialWatchAgent = initialWatch && 'agentName' in initialWatch ? initialWatch : undefined;
  const initialSourceAgent = plan?.mode === 'score_only' ? plan.sourceAgent : undefined;
  const initialEvidence = plan?.mode === 'score_only' ? plan.evidence : [];
  const initialDevice = plan?.mode === 'device_execute_then_score'
    ? { targetKey: plan.executionTarget, selection: plan.deviceSelection }
    : plan?.mode === 'benchmark' ? { selection: { clientId: plan.clientId, platform: plan.platform, agent: plan.agent, model: plan.model } } : undefined;
  const initialTeam = plan?.mode === 'device_execute_then_score' ? plan.collaboration : undefined;
  const [teamMode, setTeamMode] = useState(!!initialTeam);
  const [teamKind, setTeamKind] = useState<'swarm_skill' | 'agent_group'>(initialTeam?.assetRef.kind ?? 'swarm_skill');
  const [teamChoice, setTeamChoice] = useState(initialTeam ? JSON.stringify([
    initialDevice?.selection.clientId, initialDevice?.selection.agent, initialTeam.assetRef.kind,
    initialTeam.assetRef.name, initialTeam.assetRef.version, initialTeam.assetRef.roles]) : '');
  const initialCaseIds = plan?.mode === 'execute_then_score' || plan?.mode === 'device_execute_then_score' || plan?.mode === 'benchmark' ? plan.caseIds : undefined;
  const [deviceAgents, setDeviceAgents] = useState<ExperimentAgent[]>();
  const [observedAgents, setObservedAgents] = useState<Awaited<ReturnType<typeof requests.observedAgents>>>();
  const [diagnostics, setDiagnostics] = useState<string[]>([]);
  const [deviceAgentError, setDeviceAgentError] = useState('');
  const [observedAgentError, setObservedAgentError] = useState('');
  const agentErrors = [deviceAgentError, observedAgentError].filter(Boolean);
  const agents = useMemo(() => deviceAgents || observedAgents
    ? mergeExperimentAgents(deviceAgents ?? [], observedAgents) : undefined, [deviceAgents, observedAgents]);
  const { name: initialAgent, harness: initialHarness } = sourceAgent(source);
  const initialServerTarget = plan?.mode === 'execute_then_score' ? plan.executionTarget : undefined;
  const [agentName, setAgentName] = useState(initialAgent);
  const [agentHarness, setAgentHarness] = useState(initialHarness);
  const [name, setName] = useState<string>();
  const [openedAt] = useState(() => new Date());
  const experimentNameText = name ?? source?.name ?? defaultExperimentName(t, openedAt);
  const [assets, setAssets] = useState<{
    datasets: DatasetSummary[];
    nextDatasetCursor?: string;
    evaluators: EvaluatorDescriptor[];
    targets: ExecutionTarget[];
    limits?: ExecutionLimits;
  }>();
  const [datasetId, setDatasetId] = useState(initialDataset?.id ?? '');
  const [pinnedRevision, setPinnedRevision] = useState(initialDataset?.revision);
  const [loadedDataset, setDataset] = useState<DatasetVersion>();
  const [newDataset, setNewDataset] = useState<DatasetSource>();
  const [newMetric, setNewMetric] = useState(false);
  const [annotate, setAnnotate] = useState(false);
  const [metricRefresh, refreshMetrics] = useState(0);
  const [createdMetric, setCreatedMetric] = useState('');
  const [datasetCatalog, setDatasetCatalog] = useState<BenchmarkCatalogItem[]>([]);
  const [pendingImport, setPendingImport] = useState<{ id: string; name: string }>();
  const [importedId, setImportedId] = useState<string>();
  const selectedDataset = assets?.datasets.find(item => item.id === datasetId);
  const revision = pinnedRevision ?? selectedDataset?.revision;
  const dataset = loadedDataset?.id === datasetId && (!revision || loadedDataset.revision === revision) ? loadedDataset : undefined;
  const [executionCaseSelection, setExecutionCaseSelection] = useState<{ datasetKey: string; ids: ReadonlySet<string> }>();
  const isBenchmark = (dataset?.datasetKind ?? selectedDataset?.datasetKind ??
    (plan?.mode === 'benchmark' && datasetId === plan.dataset.id ? 'benchmark' : undefined)) === 'benchmark';
  const initialReliability = plan?.mode === 'benchmark' ? plan.reliability : undefined;
  const [reliabilityMode, setReliabilityMode] = useState(Boolean(initialReliability));
  const [reliabilityClasses, setReliabilityClasses] = useState<string[]>(() => initialReliability?.classes ?? []);
  const [reliabilitySubtypes, setReliabilitySubtypes] = useState<Record<string, string[]>>(() => {
    const grouped: Record<string, string[]> = {};
    if (initialReliability?.conditions && !Array.isArray(initialReliability.conditions)) {
      for (const [condition, klass] of Object.entries(initialReliability.conditions)) {
        grouped[klass] = [...(grouped[klass] ?? []), condition];
      }
    }
    return grouped;
  });
  const [reliabilityCatalog, setReliabilityCatalog] = useState<ReliabilityCatalog>();
  const [reliabilityCatalogError, setReliabilityCatalogError] = useState('');
  const [normalMode, setMode] = useState<ExperimentMode>(initialWatch ? 'watch'
    : plan?.mode === 'score_only' ? 'score_only' : 'execute_then_score');
  const mode = isBenchmark ? 'execute_then_score' : normalMode;
  const traceMode = mode !== 'execute_then_score';
  // Trace selection includes the source choice. The two modes share the same validation and later stages.
  const firstStep = traceMode ? 2 : 1;
  const [step, setStep] = useState(firstStep);
  const [visited, setVisited] = useState(firstStep);
  const [refs, setRefs] = useState<EvaluatorRef[]>(plan?.mode === 'benchmark' ? plan.additionalEvaluators ?? [] : plan?.evaluators.filter(ref => ref.key !== 'preset-skill-trigger') ?? []);
  const [uniform, setUniform] = useState<AttemptSettings | undefined>(plan && plan.mode !== 'benchmark' ? plan.evaluatorDefaults : undefined);
  const [evaluatorSettings, setEvaluatorSettings] = useState<readonly EvaluatorRunSettings[]>(plan && plan.mode !== 'benchmark' ? plan.evaluatorSettings ?? [] : []);
  const [target, setTarget] = useState(initialServerTarget ?? '');
  const ordinaryPlan = plan?.mode === 'device_execute_then_score' || plan?.mode === 'execute_then_score' ? plan : undefined;
  const [editedConcurrency, setConcurrency] = useState(plan?.mode === 'benchmark' ? plan.concurrency : ordinaryPlan ? ordinaryPlan.concurrency ?? 1 : undefined);
  const [editedTimeout, setTimeoutInput] = useState(plan?.mode === 'benchmark' ? plan.timeoutSeconds?.toString()
    : ordinaryPlan ? String(ordinaryPlan.agentTimeoutSeconds ?? legacyExecutionTimeoutSeconds) : undefined);
  const [device, setAdvancedTarget] = useState<{ targetKey?: string; selection: DeviceSelection } | undefined>(initialDevice);
  const selectedDevice = findExperimentDevice(deviceAgents, device);
  const advancedTarget = device && { selection: device.selection, targetKey: device.targetKey ?? selectedDevice?.targetKey ?? '' };
  const selectBenchmarkDevice = useCallback((selection: DeviceSelection) => {
    setTarget('');
    setAdvancedTarget({ selection });
  }, []);
  const [versionChoice, setVersionChoice] = useState<{ scope: string; reference: AgentEvaluationVersionRef | null } | undefined>(
    plan?.mode === 'device_execute_then_score' && (plan.agentVersion || source?.skill)
      ? { scope: JSON.stringify([projectId, plan.deviceSelection.platform, plan.deviceSelection.agent]), reference: plan.agentVersion ?? null }
      : undefined,
  );
  const [versionHistory, setVersionHistory] = useState<{ scope: string; versions?: AgentEvaluationVersion[]; error?: string }>();
  const versionPlatform = advancedTarget?.selection.platform;
  const versionAgent = advancedTarget?.selection.agent;
  const versionScope = JSON.stringify([projectId, versionPlatform, versionAgent]);
  const availableVersions = versionHistory?.scope === versionScope ? versionHistory : undefined;
  const selectedAgentVersion = versionChoice?.scope === versionScope
    ? versionChoice.reference : availableVersions?.versions?.[0];
  const [traceFilters, setTraceFilters] = useState<ExperimentTraceFilters | undefined>(() => experimentTracePeriod('7d'));
  const [selectedTraceInputs, setSelectedTraceInputs] = useState<ReadonlyMap<string, {
    input?: string; agent?: ExperimentTraceAgent;
  }>>(() => new Map(initialEvidence.map(item => [item.caseId, { agent: initialSourceAgent }])));
  const [pendingTraces, setPendingTraces] = useState<ReadonlySet<string>>(() => new Set());
  const [batchSelecting, setBatchSelecting] = useState(false);
  const selectingTraces = pendingTraces.size > 0 || batchSelecting;
  const traceSelections = useRef(new Map<string, AbortController>());
  const [mappings, setMappings] = useState<ReadonlyMap<string, ExperimentEvidence>>(() => new Map(initialEvidence.map(value => [value.caseId, value])));
  const selectedTraceIds = new Set([...mappings.keys(), ...pendingTraces]);
  const [error, setError] = useState('');
  const [datasetError, setDatasetError] = useState('');
  const [loadingDatasets, setLoadingDatasets] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingDevice, setCheckingDevice] = useState(false);
  const deviceCheck = useRef<AbortController>(undefined);
  const [checkingGrading, setCheckingGrading] = useState(false);
  const [savedId, setSavedId] = useState<string>();
  const creation = useRef<{ content: string; key: string; startKey: string }>(undefined);
  const pending = useRef<AbortController>(undefined);
  const datasetsRequest = useRef<AbortController>(undefined);
  const importRequest = useRef<AbortController>(undefined);
  const eligibleEvaluators = mode === 'watch'
    ? nativeWatchEvaluators.map(judge => assets?.evaluators.find(item => item.key === judge.key && item.version === judge.version) ?? judge)
    : assets?.evaluators ?? [];
  const selectedRefs = mode === 'watch' ? refs.filter(ref => eligibleEvaluators.some(item =>
    item.key === ref.key && item.version === ref.version)) : refs;
  const datasetKey = dataset ? dataset.id + '@' + dataset.revision : '';
  const reliability = dataset?.datasetKind === 'reliability';
  const readFaultModes = useCallback((signal: AbortSignal) => benchmark.faultModes(projectId, undefined, signal), [projectId]);
  const faultModes = useInsightRead(readFaultModes, reliability)?.data?.items;
  const savedCaseIds = datasetKey === (plan?.dataset ? plan.dataset.id + '@' + plan.dataset.revision : '') ? initialCaseIds : undefined;
  const selectedExecutionCaseIds = useMemo<ReadonlySet<string>>(() => executionCaseSelection?.datasetKey === datasetKey
    ? executionCaseSelection.ids : new Set(savedCaseIds ?? (isBenchmark ? [] : dataset?.cases.map(item => item.id))), [datasetKey, dataset, executionCaseSelection, savedCaseIds, isBenchmark]);
  const skill = useExperimentSkill(projectId, dataset, advancedTarget?.selection, selectedExecutionCaseIds, mode === 'execute_then_score' && !isBenchmark && !teamMode, metricRefresh, source?.skill ?? initialSkill);
  const supportsSkillSnapshot = selectedDevice || target ? Boolean(selectedDevice?.supportsSkillSnapshot || skill.target) : undefined;
  const unsupportedSkill = skill.active && !skill.trigger && supportsSkillSnapshot === false;
  const limits = executionLimits(assets?.limits ?? ordinaryExecutionLimits, {
    active: skill.active, trigger: skill.trigger, supportsSkillSnapshot,
  });
  const concurrency = skill.trigger ? limits.defaultConcurrency : editedConcurrency ?? limits.defaultConcurrency;
  // Trigger analysis uses a model with no editable device timeout.
  const triggerTimeout = source?.skill?.preset === 'trigger' ? ordinaryPlan?.agentTimeoutSeconds : undefined;
  const timeout = String((skill.trigger ? triggerTimeout : editedTimeout) ?? limits.defaultTimeoutSeconds);
  const agentTimeoutSeconds = Number(timeout);
  const validTimeout = Number.isInteger(agentTimeoutSeconds) && agentTimeoutSeconds >= limits.minTimeoutSeconds &&
    agentTimeoutSeconds <= limits.maxTimeoutSeconds;
  const validRunLimits = validTimeout && Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= limits.maxConcurrency;
  const timeoutError = validTimeout ? undefined : t(skill.active && !unsupportedSkill ? k + 'skillTimeoutError' : k + 'timeoutError',
    { min: limits.minTimeoutSeconds, max: limits.maxTimeoutSeconds });
  const onBenchmarkReady = useCallback(() => {
    setVisited(value => Math.max(value, 3));
    setStep(value => value === 2 ? 3 : value);
  }, []);
  const datasetResolved = !datasetId || Boolean(dataset) || Boolean(selectedDataset);
  const reliabilityAvailable = Boolean(isBenchmark && (dataset?.benchmark?.adapterKey ?? selectedDataset?.benchmark?.adapterKey) === 'harbor');
  const selectedReliabilityConditions = useMemo(() => (
    reliabilityCatalog?.classes
      .filter(group => reliabilityClasses.includes(group.key))
      .flatMap(group => reliabilityClassConditions(reliabilityCatalog.conditions, group)
        .filter(name => (reliabilitySubtypes[group.key] ?? group.defaults).includes(name))) ?? []
  ), [reliabilityCatalog, reliabilityClasses, reliabilitySubtypes]);
  const reliabilitySelection = useMemo(() => (
    reliabilityMode && reliabilityCatalog && reliabilityClasses.length > 0
      ? { classes: reliabilityClasses, conditions: selectedReliabilityConditions }
      : undefined
  ), [reliabilityMode, reliabilityCatalog, reliabilityClasses, selectedReliabilityConditions]);
  const reliabilityPreviewSlots = useMemo(() => (
    reliabilitySelection && reliabilityCatalog
      ? reliabilitySlots(reliabilityCatalog.defaults, selectedReliabilityConditions)
      : undefined
  ), [reliabilitySelection, reliabilityCatalog, selectedReliabilityConditions]);
  const benchmarkExperiment = useBenchmarkExperiment({
    projectId, metricRefresh, dataset: dataset?.datasetKind === 'benchmark' ? dataset : undefined,
    evaluators: assets?.evaluators ?? [], step, agent: agentName, agentHarness, caseIds: selectedExecutionCaseIds,
    device: device?.selection, server: target, onDevice: selectBenchmarkDevice,
    timeoutInput: dataset?.benchmark?.adapterKey === 'harbor' ? editedTimeout : timeout,
    setTimeoutInput, concurrency, setConcurrency,
    initialPlan: plan?.mode === 'benchmark' && datasetId === plan.dataset.id ? plan : undefined,
    agentSkill: plan?.mode === 'benchmark' && datasetId === plan.dataset.id ? plan.agentSkill : undefined,
    reliability: reliabilitySelection,
    onReady: onBenchmarkReady,
  });
  const checkingExecution = checkingDevice || benchmarkExperiment.checking;
  const serverTargets = dataset?.datasetKind === 'reliability' || agentName !== initialAgent ? []
    : (assets?.targets ?? []).filter(item => item.key === initialServerTarget && item.key !== 'device');
  const benchmarkAdapter = dataset?.benchmark?.adapterKey ??
    (plan?.mode === 'benchmark' && datasetId === plan.dataset.id ? plan.adapterKey : undefined);
  const harborAgentChoices = isBenchmark && (!benchmarkAdapter || benchmarkAdapter === 'harbor');
  const agentChoices = experimentAgentChoices(agents, traceMode ? { kind: 'trace' } : isBenchmark
    ? { kind: 'benchmark', targets: benchmarkExperiment.targets, harbor: harborAgentChoices, reliabilityOnly: reliabilityMode }
    : { kind: 'dataset', reliability });
  const activeAgent = matchExperimentAgent(agentChoices, agentName, agentHarness);
  const agentAvailable = Boolean(activeAgent && !activeAgent.disabled);
  const agentOptions = agentChoices.filter(agent => !agent.disabled).map(agent => ({
    value: agent.id, label: evaluationPublicText(labelForAgent(agent)), keywords: [agent.name, agent.harness].join(' '),
  }));
  const agentLoading = isBenchmark ? !benchmarkExperiment.targets && !benchmarkExperiment.targetError
    : !deviceAgents && !deviceAgentError && !agentOptions.length;
  const noExecutionAgent = !traceMode && !agentLoading && !agentOptions.length;
  const selectedHarness = activeAgent?.harness ?? agentHarness;
  const runModes = skill.trigger ? undefined : experimentRunModes(agentName, selectedHarness, mode, isBenchmark);
  const teamActive = teamMode && runModes === 'team';
  const chooseTeam = teamKind === 'swarm_skill' ? 'team.chooseSkill' : 'team.chooseGroup';
  function teamStateFor(target: typeof selectedDevice) {
    const teamDevice = teamActive && target && target.agent === agentName && isEnterpriseExperimentTarget(target)
      ? target : undefined;
    const teamOptions = (teamDevice?.teamAssets ?? []).filter(a => a.kind === teamKind).map(asset => ({
      asset, key: JSON.stringify([teamDevice?.clientId, teamDevice?.agent, asset.kind, asset.name, asset.version, asset.roles]),
    }));
    const selectedTeam = teamOptions.find(item => item.key === teamChoice)?.asset;
    const capacity = experimentTeamCapacity(teamDevice?.teamQuota, selectedExecutionCaseIds.size);
    return { teamDevice, teamOptions, selectedTeam, capacity, sync: teamDevice?.teamSync?.[teamKind] };
  }
  const { teamDevice, teamOptions, selectedTeam, sync: teamSync, capacity: { seats, required, shortage } } = teamStateFor(selectedDevice);
  const teamHint = teamAssetHint(agentName, teamDevice, teamOptions.length, Boolean(deviceAgentError), !deviceAgents, teamSync);
  // With some slots left, allow returning to the case picker to reduce the selection.
  const teamBlocked = teamMode && (!selectedTeam || (step === 4 && teamSync?.state === 'cached') || (step === 1 ? seats === 0 : shortage > 0));
  const checkTeamMembers = teamActive && selectedRefs.some(ref => ref.key === 'preset-team-checks');
  const checkIssue = useMemo(() => {
    if (!checkTeamMembers) return;
    for (const row of dataset?.cases ?? []) {
      if (!selectedExecutionCaseIds.has(row.id)) continue;
      const validation = validateTeamChecks(row.trajectory);
      if (!validation.checks) return { id: row.id, ...validation };
    }
  }, [checkTeamMembers, dataset, selectedExecutionCaseIds]);
  const missingChecks = !!checkIssue;
  const checksMessage = checkIssue?.reference ? t('team.invalidReference', {
    id: checkIssue.id, check: checkIssue.check!, reference: checkIssue.reference,
  }) : t('team.missingChecks');
  const teamSummary = <div className="space-y-1 text-xs">
    <p role="status">{required === undefined ? t('team.pendingCases') : t('team.required', { count: required })} · {seats === undefined
      ? t('team.unknownQuota') : t('team.seats', { available: seats, limit: teamDevice?.teamQuota?.limit })}</p>
    {shortage > 0 && <p role="alert" className="text-error">{seats === 0
      ? t('team.full') : t('team.shortage', { count: shortage })}</p>}
  </div>;
  const traceAgentName = activeAgent ? activeAgent.traceAgentName :
    [initialWatchAgent, initialSourceAgent].find(agent => agent?.agentName === agentName)?.traceAgentName;
  const watch = mode === 'watch' ? watchTraceSource(agentName, { agentHarness: selectedHarness, traceAgentName }) : undefined;
  const { agent: traceSource, mixed } = selectedTraceSource([...mappings.keys()].map(id => selectedTraceInputs.get(id)?.agent));
  const sourceChoice = traceSource && matchExperimentAgent(agentChoices, traceSource.agentName, traceSource.agentHarness);
  const traceSourceLabel = mixed ? t(k+'multipleAgents') : sourceChoice ? labelForAgent(sourceChoice) : traceSource?.agentName || '—';
  const agentLabel = activeAgent ? labelForAgent(activeAgent) : agentName;
  function labelForAgent(agent: NonNullable<typeof activeAgent>) {
    if (!traceMode && isOpenCodeRuntime(agent.name, agent.harness)) return t(k+'defaultOpenCode');
    if (!agent.harness) return isBenchmark ? agent.label : t('evaluation.experimentForm.agentWithHarness', {
      agent: agent.label, harness: t('evaluation.experimentForm.unknownHarness'),
    });
    const harnesses: Record<string, string> = { opencode: 'OpenCode', xiaoo: 'xiaoO', openjiuwen: 'JiuwenSwarm' };
    const enterprise = isEnterpriseExperimentTarget({ agent: agent.name, platform: agent.harness });
    const harness = enterprise ? 'JiuwenSwarm Enterprise' : harnesses[agent.harness] || agent.harness;
    if (agent.label.toLowerCase() === harness.toLowerCase()) return harness;
    return t('evaluation.experimentForm.agentWithHarness', { agent: agent.label, harness });
  }
  const localizedError = isBenchmark ? evaluationPublicText(error || benchmarkExperiment.error) : error;
  const referenceCases = dataset ? dataset.cases.filter(item =>
    mode === 'execute_then_score' ? selectedExecutionCaseIds.has(item.id) : mappings.has(item.id))
    : [...mappings.values()].map(item => ({
      id: item.caseId, input: selectedTraceInputs.get(item.caseId)?.input ?? item.caseId, expectedOutput: '',
    }));
  const evaluationContext = evaluatorSelectionContext({
    mode, allowTrajectory: mode !== 'execute_then_score' || Boolean(advancedTarget), datasetKind: dataset?.datasetKind,
    cases: referenceCases, mappings,
  });
  const evaluatorCards = skill.active ? skill.filter(eligibleEvaluators) : eligibleEvaluators;
  const selectionIssue = selectedEvaluatorIssue(evaluatorCards, selectedRefs, evaluationContext);
  const activeSettings = mode === 'watch' ? [] : selectedRunOverrides(selectedRefs, evaluatorCards, evaluatorSettings);
  const defaults = mode !== 'watch' && evaluatorCards.some(card => supportsAttempts(card) && selectedRefs.some(ref => ref.key === card.key && ref.version === card.version)) ? uniform : undefined;
  const invalidSettings = (defaults && (defaults.timeoutSeconds === undefined || defaults.maxRetries === undefined)) ||
    [...activeSettings, ...(defaults ? [{ ...defaults, matching: undefined }] : [])].some(({ timeoutSeconds, maxRetries, matching }) =>
    (timeoutSeconds !== undefined && (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 3600)) ||
    (maxRetries !== undefined && (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3)) ||
    Object.values(matching ?? {}).some(value => typeof value === 'number' && (!Number.isInteger(value) || value < 0 || value > 100)));

  function setSelectedExecutionCaseIds(next: ReadonlySet<string> | ((previous: ReadonlySet<string>) => ReadonlySet<string>)) {
    setError('');
    if (isBenchmark) benchmarkExperiment.resetPreparation();
    setExecutionCaseSelection(previous => ({
      datasetKey, ids: typeof next === 'function'
        ? next(previous?.datasetKey === datasetKey ? previous.ids : selectedExecutionCaseIds) : next,
    }));
  }

  useEffect(() => {
    if (assets && datasetResolved && reliabilityMode && !reliabilityAvailable) {
      setReliabilityMode(false);
    }
  }, [assets, datasetResolved, reliabilityAvailable, reliabilityMode]);

  useEffect(() => {
    if (!reliabilityMode || reliabilityCatalog) return;
    const active = new AbortController();
    setReliabilityCatalogError('');
    benchmark.reliabilityCatalog(projectId, active.signal).then(catalog => {
      if (active.signal.aborted) return;
      setReliabilityCatalog(catalog);
      setReliabilityClasses(current => {
        const valid = current.filter(key => catalog.classes.some(group => group.key === key));
        return valid.length ? valid : catalog.classes.map(group => group.key);
      });
      setReliabilitySubtypes(current => {
        const next: Record<string, string[]> = { ...current };
        const initialList = Array.isArray(initialReliability?.conditions) ? initialReliability.conditions : undefined;
        for (const group of catalog.classes) {
          if (!next[group.key]?.length) {
            const restored = initialList?.filter(name => catalog.conditions.some(cond => cond.name === name && cond.class === group.key));
            next[group.key] = restored?.length ? restored : group.defaults;
          }
        }
        return next;
      });
    }).catch(failure => {
      if (!active.signal.aborted) setReliabilityCatalogError(errorMessage(failure));
    });
    return () => active.abort();
  }, [projectId, reliabilityMode, reliabilityCatalog, initialReliability]);

  useEffect(() => {
    const active = new AbortController();
    Promise.all([
      api.list(projectId, undefined, active.signal),
      api.listEvaluators(projectId, active.signal, false, true),
      api.listExecutionTargets(projectId, active.signal),
    ]).then(([datasets, evaluators, targets]) => {
      if (!active.signal.aborted) setAssets({
        datasets: datasets.items, nextDatasetCursor: datasets.nextCursor,
        evaluators: evaluators.items, targets: targets.items, limits: targets.limits,
      });
    }).catch(failure => { if (!active.signal.aborted) setError(errorMessage(failure)); });
    const selections = traceSelections.current;
    return () => {
      active.abort();
      pending.current?.abort();
      deviceCheck.current?.abort();
      datasetsRequest.current?.abort();
      importRequest.current?.abort();
      for (const request of selections.values()) request.abort();
      selections.clear();
    };
  }, [projectId]);

  const updateEvaluatorCatalog = useEffectEvent((evaluators: EvaluatorDescriptor[]) => {
    setAssets(previous => previous && {
      ...previous, evaluators: refreshExperimentEvaluators(previous.evaluators, evaluators, refs),
    });
  });
  useEffect(() => {
    if (step !== 3 || isBenchmark) return;
    let active: AbortController | undefined;
    function refresh() {
      active?.abort();
      const request = new AbortController();
      active = request;
      void api.listEvaluators(projectId, request.signal, false, true).then(result => {
        if (!request.signal.aborted) updateEvaluatorCatalog(result.items);
      }).catch(() => { /* Keep the last catalogue and retry on the next refresh. */ });
    }
    function refreshWhenVisible() {
      if (document.visibilityState === 'visible') refresh();
    }
    const channel = openEvaluatorCatalogueChannel(projectId);
    channel?.addEventListener('message', refresh);
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      active?.abort();
      channel?.close();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [projectId, step, isBenchmark, metricRefresh]);

  useEffect(() => {
    const active = new AbortController();
    setObservedAgents(undefined);
    setObservedAgentError('');
    void requests.observedAgents(projectId, active.signal).then(value => {
      if (!active.signal.aborted) setObservedAgents(value);
    }).catch(failure => { if (!active.signal.aborted) setObservedAgentError(errorMessage(failure)); });
    return () => active.abort();
  }, [projectId]);

  useEffect(() => {
    setDeviceAgents(undefined);
    setDeviceAgentError('');
  }, [projectId]);

  const pollAgents = (step <= 2 || teamActive) && !checkingExecution;
  useEffect(() => {
    if (!pollAgents) return;
    const active = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const { agents: available, traceGenerationDiagnostics } = await requests.agents(projectId, active.signal);
        if (!active.signal.aborted) {
          setDeviceAgents(available);
          setDiagnostics((traceGenerationDiagnostics ?? []).map(item => [item.host, item.platform, item.message, item.code].filter(Boolean).join(' · ')));
          setDeviceAgentError('');
        }
      } catch (failure) {
        if (!active.signal.aborted) setDeviceAgentError(errorMessage(failure));
      } finally {
        if (!active.signal.aborted) timer = setTimeout(refresh, 10_000);
      }
    }
    void refresh();
    return () => { active.abort(); clearTimeout(timer); };
  }, [projectId, pollAgents]);

  useEffect(() => {
    if (!versionPlatform || !versionAgent) return;
    const active = new AbortController();
    agentVersionsApi.list(projectId, { platform: versionPlatform, agentName: versionAgent }, active.signal).then(
      value => { if (!active.signal.aborted) setVersionHistory({ scope: versionScope, versions: value.versions }); },
      failure => { if (!active.signal.aborted) setVersionHistory({ scope: versionScope, error: errorMessage(failure) }); },
    );
    return () => active.abort();
  }, [projectId, versionAgent, versionPlatform, versionScope]);

  useEffect(() => {
    if (!datasetId) return;
    const active = new AbortController();
    readExperimentDatasetVersion(projectId, datasetId, revision, active.signal).then(item => {
      if (!active.signal.aborted) setDataset(item);
    }).catch(failure => { if (!active.signal.aborted) setDatasetError(errorMessage(failure)); });
    return () => active.abort();
  }, [projectId, datasetId, revision]);

  useEffect(() => {
    const active = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const { items } = await benchmark.catalog(projectId, active.signal);
        if (active.signal.aborted) return;
        setDatasetCatalog(items);
        if (!pendingImport) return;
        const item = items.find(entry => entry.id === pendingImport.id);
        if (item?.state === 'ready' && item.datasetId) {
          setDatasetId(item.datasetId);
          setImportedId(item.datasetId);
          setPendingImport(undefined);
          setMode('execute_then_score');
          setDatasetError('');
          return;
        }
        if (item?.state === 'unavailable') {
          setPendingImport(undefined);
          setDatasetError(t('evaluation.experimentDataset.importUnavailable'));
          return;
        }
      } catch (error) {
        if (!active.signal.aborted && pendingImport) setDatasetError(errorMessage(error));
      }
      if (!active.signal.aborted && pendingImport) timeout = setTimeout(() => void load(), 2_000);
    }
    void load();
    return () => { active.abort(); if (timeout) clearTimeout(timeout); };
  }, [projectId, pendingImport, t]);

  async function loadMoreDatasets() {
    const cursor = assets?.nextDatasetCursor;
    if (!cursor || loadingDatasets) return;
    const active = new AbortController();
    datasetsRequest.current = active;
    setLoadingDatasets(true);
    setDatasetError('');
    try {
      const page = await api.list(projectId, cursor, active.signal);
      if (!active.signal.aborted) setAssets(previous => previous && ({
        ...previous,
        datasets: [...previous.datasets, ...page.items],
        nextDatasetCursor: page.nextCursor,
      }));
    } catch (failure) {
      if (!active.signal.aborted) setDatasetError(errorMessage(failure));
    } finally {
      if (!active.signal.aborted) setLoadingDatasets(false);
    }
  }

  function clearTraceSelections() {
    for (const request of traceSelections.current.values()) request.abort();
    traceSelections.current.clear();
    setPendingTraces(new Set());
    setBatchSelecting(false);
    setError('');
    setAnnotate(false);
    setMappings(new Map());
    setSelectedTraceInputs(new Map());
  }

  async function selectTrace(row: TraceRun, batchSignal?: AbortSignal): Promise<boolean> {
    const { executionId } = row;
    if (batchSignal?.aborted) return false;
    if (mappings.has(executionId)) {
      setError('');
      setMappings(previous => {
        const updated = new Map(previous);
        updated.delete(executionId);
        return updated;
      });
      setSelectedTraceInputs(previous => {
        if (!previous.has(executionId)) return previous;
        const next = new Map(previous);
        next.delete(executionId);
        return next;
      });
      return true;
    }
    const inFlight = traceSelections.current.get(executionId);
    if (inFlight) {
      inFlight.abort();
      traceSelections.current.delete(executionId);
      setPendingTraces(new Set(traceSelections.current.keys()));
      return true;
    }
    if (mappings.size + traceSelections.current.size >= maxExperimentCases) {
      setError(t('evaluation.experimentForm.tooManyTraces'));
      return false;
    }

    const active = new AbortController();
    const signal = batchSignal ? AbortSignal.any([active.signal, batchSignal]) : active.signal;
    traceSelections.current.set(executionId, active);
    setPendingTraces(new Set(traceSelections.current.keys()));
    setError('');
    try {
      const [traceId, executionSpanId] = executionId.split(':');
      const detail = await observation.detail(projectId, traceId, signal, executionSpanId);
      if (signal.aborted) return false;
      const span = preferredOutput(detail, executionSpanId);
      if (!span || detail.indexing) {
        setError(t('evaluation.experimentForm.traceOutputUnavailable'));
        return false;
      }
      const selection = { caseId: executionId, traceId, ...(executionSpanId && { executionSpanId }), revision: detail.revision, spanId: span.spanId };
      setMappings(previous => new Map(previous).set(selection.caseId, selection));
      setSelectedTraceInputs(previous => new Map(previous).set(executionId, { input: row.input, agent: traceRowAgent(row) }));
      return true;
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure));
      return false;
    } finally {
      if (traceSelections.current.get(executionId) === active) {
        traceSelections.current.delete(executionId);
        setPendingTraces(new Set(traceSelections.current.keys()));
      }
    }
  }

  function changeMode(next: 'watch' | 'score_only') {
    if (next === mode) return;
    setVisited(firstStep);
    setError('');
    setMode(next);
  }

  const serverTargetSelected = serverTargets.some(item => item.key === target);
  const reusingServerTarget = mode === 'execute_then_score' && !isBenchmark && agentName === initialAgent &&
    target === initialServerTarget && serverTargetSelected;
  const selectedModel = advancedTarget?.selection.model;
  const needsConversationDevice = Boolean(mode === 'execute_then_score' && !isBenchmark &&
    dataset?.cases.some(row => selectedExecutionCaseIds.has(row.id) && Array.isArray(row.values.turns) && row.values.turns.length > 1));
  const deviceTargetSelected = Boolean(selectedDevice &&
    supportsDatasetExecution(selectedDevice, reliability) &&
    (!selectedModel || selectedDevice.models.some(item => item.id === selectedModel)));
  // Some hosts are discoverable only after a benchmark is selected. Allow returning to the catalog if none match.
  const specialDatasetsOnly = noExecutionAgent && !agentName && !skill.pin && !datasetId;
  const executionReady = skill.trigger || specialDatasetsOnly || (noExecutionAgent && !!datasetId) ||
    ((agentAvailable || reusingServerTarget) && (isBenchmark ? Boolean(device) : validTimeout && (advancedTarget ? deviceTargetSelected : serverTargetSelected)));
  const designIssue = datasetId && dataset?.id !== datasetId ? 'evaluation.experimentForm.selectADataset'
    : isBenchmark && dataset?.benchmark?.status !== 'ready' ? 'evaluation.benchmarkExperimentForm.theDatasetIsNotReady'
      : reliabilityMode && (!reliabilityCatalog || reliabilityClasses.length === 0) ? 'evaluation.reliability.selectClassRequired'
        : undefined;

  const evaluatorIssue = isBenchmark || skill.trigger ? '' : !selectedRefs.length ? t('evaluation.experimentForm.selectAnEvaluator')
    : selectionIssue ? t('evaluation.experimentParity.gate.' + selectionIssue.code, { missing: selectionIssue.missing ?? 0, total: selectionIssue.total ?? 0 })
      : !skill.active && invalidSettings ? t('evaluation.evaluatorRunSettings.invalid') : '';
  const skillError = unsupportedSkill ? t(k+'snapshot') : skill.issue || (skill.active && !skill.trigger && !validRunLimits ? t(k+'limits') : '');
  function deviceIssue(available: ExperimentAgent[] | undefined, server: boolean) {
    if (!agentName.trim()) return t(k + 'agentRequired');
    const issue = datasetExecutionIssue(findExperimentDevice(available, device), {
      server: !device && server, reliability, model: selectedModel, multiTurn: needsConversationDevice, skill: skill.active,
    });
    return issue && t(k + issue, { agent: agentLabel, dataset: dataset?.name ?? '' });
  }

  async function checkDevice() {
    const request = new AbortController();
    deviceCheck.current = request;
    setCheckingDevice(true);
    try {
      // A host can disappear or change capabilities between the initial choice and the last checked case.
      const available = device ? await requests.agents(projectId, request.signal) : undefined;
      const servers = !device ? await api.listExecutionTargets(projectId, request.signal) : undefined;
      if (request.signal.aborted) return false;
      if (available) {
        setDeviceAgents(available.agents);
        setDeviceAgentError('');
      }
      const issue = deviceIssue(available?.agents, serverTargetSelected && !!servers?.items.some(item => item.key === target));
      if (issue) setError(issue);
      if (!issue && teamMode) {
        const fresh = teamStateFor(findExperimentDevice(available?.agents, device));
        return !!fresh.selectedTeam && !fresh.capacity.shortage && (step !== 4 || fresh.sync?.state !== 'cached');
      }
      return !issue;
    } catch (failure) {
      if (!request.signal.aborted) setError(t(k + 'checkFailed') + ' ' + errorMessage(failure));
      return false;
    } finally {
      if (deviceCheck.current === request) {
        deviceCheck.current = undefined;
        setCheckingDevice(false);
      }
    }
  }

  async function nextStep() {
    if (pendingImport || checkingExecution || deviceCheck.current || step === 2 && selectingTraces) return;
    setError('');
    if (step === 3 && evaluatorIssue) { setError(evaluatorIssue); return; }
    if (step === 1 && !executionReady) {
      setError(timeoutError ?? t(agentAvailable ? 'evaluation.experimentForm.selectAnExecutionTargetAndA' : 'evaluation.experimentAutomatic.selectAgent'));
      return;
    }
    if (teamBlocked) return;
    if (step === 3 && missingChecks) { setError(checksMessage); return; }
    if (step === 2 && skillError) { setError(skillError); return; }
    if (step === 2 && designIssue) {
      setError(t(designIssue));
      return;
    }
    if (step === 2 && mode === 'score_only' && !mappings.size) {
      setError(t('evaluation.experimentForm.selectTraceOutputsForToCases'));
      return;
    }
    if (step === 2 && !traceMode) {
      if (!dataset) { setError(t('evaluation.experimentForm.selectADataset')); return; }
      const max = isBenchmark ? 500 : maxExperimentCases;
      if (!selectedExecutionCaseIds.size || selectedExecutionCaseIds.size > max) {
        setError(t('evaluation.experimentParity.selectExecutionCases', { max }));
        return;
      }
      if (isBenchmark) {
        await benchmarkExperiment.continueAfterPreparation(agentLabel);
        return;
      }
      if (!validRunLimits) {
        setError(t('evaluation.experimentForm.invalidExecutionLimits', { max: limits.maxConcurrency, minTimeout: limits.minTimeoutSeconds, maxTimeout: limits.maxTimeoutSeconds }));
        return;
      }
      if (!skill.trigger && !(await checkDevice())) return;
    }
    setVisited(value => Math.max(value, step + 1));
    setStep(step + 1);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingImport) return;
    if (pending.current || deviceCheck.current) return;
    if (step < 4) { await nextStep(); return; }
    if (!experimentNameText.trim()) { setError(t('evaluation.experimentForm.enterAnExperimentName')); return; }
    if (designIssue) { setError(t(designIssue)); return; }
    setError('');
    if (isBenchmark) {
      try {
        await saveExperiment({ name: experimentNameText.trim(), plan: benchmarkExperiment.makePlan(refs) });
      } catch (failure) {
        setError(errorMessage(failure));
      }
      return;
    }
    if (missingChecks) { setError(checksMessage); return; }
    if (teamBlocked) return;
    if (skillError) { setError(skillError); return; }
    if (!skill.trigger && !selectedRefs.length) {
      setError(t('evaluation.experimentForm.selectAnEvaluator'));
      return;
    }
    if (!skill.trigger && selectionIssue) {
      setError(t('evaluation.experimentParity.gate.' + selectionIssue.code, {
        missing: selectionIssue.missing ?? 0, total: selectionIssue.total ?? 0,
      }));
      return;
    }
    if (datasetId && dataset?.id !== datasetId) {
      setError(t('evaluation.experimentForm.selectADataset'));
      return;
    }
    const evidence = dataset ? dataset.cases.flatMap(item => {
      const selected = mappings.get(item.id);
      if (!selected) return [];
      return [watch ? initialWatchEvidence(selected, dataset, item.expectedOutput) : selected];
    }) : [...mappings.values()];
    if (traceMode && ((!watch && !evidence.length) || evidence.length > maxExperimentCases)) {
      setError(t('evaluation.experimentForm.selectTraceOutputsForToCases'));
      return;
    }
    if (mode === 'execute_then_score' && !validRunLimits) {
      setError(t('evaluation.experimentForm.invalidExecutionLimits', { max: limits.maxConcurrency, minTimeout: limits.minTimeoutSeconds, maxTimeout: limits.maxTimeoutSeconds }));
      return;
    }
    if (!traceMode && !skill.trigger) {
      const issue = deviceIssue(deviceAgents, serverTargetSelected);
      if (!dataset || issue) { setError(issue || t('evaluation.experimentForm.selectADataset')); return; }
    }
    if (mode === 'execute_then_score' && (!selectedExecutionCaseIds.size || selectedExecutionCaseIds.size > maxExperimentCases)) {
      setError(t('evaluation.experimentParity.selectExecutionCases', { max: maxExperimentCases }));
      return;
    }
    const experimentName = experimentNameText.trim();
    const asset = dataset && { id: dataset.id, revision: dataset.revision, digest: dataset.digest };
    const agentVersion = selectedAgentVersion && {
      id: selectedAgentVersion.id, revision: selectedAgentVersion.revision, digest: selectedAgentVersion.digest,
    };
    let nextPlan: ExperimentPlan;
    if (watch) {
      nextPlan = { mode: 'score_only', evaluators: selectedRefs, evidence, watch };
    } else if (mode === 'score_only') {
      nextPlan = { mode, evaluators: selectedRefs, evidence, ...(asset && { dataset: asset }),
        ...(traceSource && { sourceAgent: traceSource }) };
    } else if (asset) {
      const caseIds = referenceCases.map(item => item.id);
      const selection = { concurrency, agentTimeoutSeconds, ...(caseIds.length !== dataset?.cases.length && { caseIds }) };
      nextPlan = advancedTarget
        ? { mode: 'device_execute_then_score', dataset: asset, evaluators: selectedRefs, executionTarget: advancedTarget.targetKey, ...selection,
            deviceSelection: advancedTarget.selection,
            ...(teamActive && selectedTeam && { collaboration: { mode: 'team' as const, assetRef: selectedTeam } }),
            ...(agentVersion && { agentVersion }) }
        : { mode: 'execute_then_score', dataset: asset, evaluators: selectedRefs, executionTarget: target, ...selection };
    } else {
      return;
    }
    if (teamActive && !(await checkDevice())) return;
    await saveExperiment({ name: experimentName, plan: { ...nextPlan,
      ...(activeSettings.length && { evaluatorSettings: activeSettings }), ...(defaults && { evaluatorDefaults: defaults }),
    } });
  }

  async function saveExperiment(draft: ExperimentDraft) {
    const content = JSON.stringify([draft, skill.active && skill.asset, skill.active && skill.model, skill.disabled]);
    if (creation.current?.content !== content) creation.current = { content, key: requestUuid(), startKey: requestUuid() };
    const active = new AbortController();
    pending.current = active;
    setSaving(true);
    try {
      const saved = skill.active
        ? await skill.create(draft, selectedRefs, agentTimeoutSeconds, creation.current.key, active.signal)
        : await api.createExperiment(projectId, draft, creation.current.key, active.signal);
      if (active.signal.aborted) return;
      setSavedId(saved.id);
      setCheckingGrading(draft.plan.mode !== 'benchmark' || Boolean(draft.plan.additionalEvaluators?.length));
      await api.startExperiment(projectId, saved.id, creation.current.startKey, active.signal);
      if (!active.signal.aborted) router.push(`/experiments/${encodeURIComponent(saved.id)}`);
    } catch (failure) {
      if (!active.signal.aborted) setError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!active.signal.aborted) { setSaving(false); setCheckingGrading(false); }
    }
  }

  if (!assets) {
    return error ? <p role="alert" className="break-words text-sm text-error">{error}</p>
      : <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentForm.loadingExperimentConfiguration')}</p>;
  }

  function chooseDataset(nextDatasetId: string, nextRevision?: string) {
    if (nextDatasetId && nextDatasetId === datasetId && nextRevision === revision && !pendingImport) return;
    benchmarkExperiment.resetDataset();
    setVisited(2);
    setError('');
    importRequest.current?.abort();
    // Keep the version menu available during a switch, without exposing stale cases.
    if (nextDatasetId !== datasetId) setDataset(undefined);
    setDatasetError('');
    setPendingImport(undefined);
    setImportedId(undefined);
    setExecutionCaseSelection(undefined);
    clearTraceSelections();
    setPinnedRevision(nextRevision);
    setRefs([]);
    setDatasetId(nextDatasetId);
    setMode('execute_then_score');
  }
  const datasetRows = [
    ...assets.datasets.map(item => ({ id: item.id, name: item.name, datasetId: item.id, revision: item.revision, count: item.caseCount, state: 'ready' as const,
      kind: item.tags.includes('skill-trigger') ? 'trigger' as const : item.datasetKind,
      description: item.description || item.benchmark?.displayName || item.tags.filter(tag => tag !== 'skill-trigger').join(' · '),
      updatedAt: item.updatedAt, tags: item.tags,
      disabled: (teamMode && (item.datasetKind === 'benchmark' || item.tags.includes('skill-trigger'))) ||
        (skill.pin && item.datasetKind !== 'ideal_output') ||
        (specialDatasetsOnly && item.datasetKind !== 'benchmark' && !item.tags.includes('skill-trigger')) })),
    ...datasetCatalog.filter(item => !assets.datasets.some(dataset => dataset.id === item.datasetId))
      .map(item => ({ ...item, revision: undefined, count: item.caseCount, disabled:skill.pin || teamMode })),
  ];
  function useCatalogDataset(item: typeof datasetRows[number]) {
    if (item.datasetId) { chooseDataset(item.datasetId, item.revision); return; }
    chooseDataset('');
    const pending = { id: item.id, name: item.name };
    setPendingImport(pending);
    if (item.state !== 'available') return;
    const active = new AbortController();
    importRequest.current = active;
    void benchmark.importDataset(projectId, item.id, active.signal).catch(error => {
      if (active.signal.aborted) return;
      setPendingImport(current => current === pending ? undefined : current);
      setDatasetError(errorMessage(error));
    }).finally(() => {
      if (importRequest.current === active) importRequest.current = undefined;
    });
  }
  const datasetStatus = pendingImport ? datasetCatalog.find(item => item.id === pendingImport.id)?.state : undefined;
  const sourceSummary = mode === 'watch' ? t('evaluation.experimentAutomatic.watchInitialCount', { count: mappings.size })
    : reliabilityPreviewSlots
      ? t('evaluation.reliability.runCountSummary', {
        tasks: selectedExecutionCaseIds.size,
        slots: reliabilityPreviewSlots.length,
        total: selectedExecutionCaseIds.size * reliabilityPreviewSlots.length,
      })
    : t(mode === 'score_only' ? 'evaluation.experimentParity.scoreCases'
      : isBenchmark ? 'evaluation.benchmarkExperimentForm.generateCases' : 'evaluation.experimentParity.executeCases', {
      count: mode === 'score_only' ? mappings.size : selectedExecutionCaseIds.size,
    });

  const currentRevision = revision ?? dataset?.revision;
  const revisions = loadedDataset?.id === datasetId ? loadedDataset.revisions : undefined;
  const versionLabel = t('evaluation.experimentForm.datasetVersion');
  const displayedEvaluators = isBenchmark
    ? benchmarkExperiment.supportsAdditional ? benchmarkExperiment.evaluatorOptions : []
    : evaluatorCards;
  const official = isBenchmark ? benchmarkExperiment.official : skill.official;
  const included = isBenchmark ? refs : selectedRefs;
  const labels = evaluatorLabels(t);
  const evaluatorNames = [official?.name, ...included.map(item => displayedEvaluators.find(other => other.key === item.key)?.name ||
    labels[item.key]?.name || item.key)].filter(Boolean);
  const summaries = [
    traceMode ? t(k+'review') : skill.trigger ? [t(k+'triggerAnalysis'), skill.label].filter(Boolean).join(' · ') : [agentLabel || t(k+'run'), skill.asset && skill.active ? skill.label! : ''].filter(Boolean).join(' · '),
    traceMode ? (mappings.size || watch ? sourceSummary : t(k+'chooseTrace')) : dataset?.name || t(k+'chooseData'),
    evaluatorNames.length ? evaluatorNames.join('、') : t(k+'selectMetric'),
    step === 4 ? experimentNameText : t(k+'reviewData'),
  ];
  function resetTeam() {
    setTeamMode(false);
    setTeamChoice('');
    setTeamKind('swarm_skill');
    if (teamMode) setRefs(previous => previous.filter(ref => ref.key !== 'preset-team-checks'));
  }

  function changeSource(trace:boolean) {
    if (trace === traceMode) return;
    chooseDataset('');
    setMode(trace ? 'score_only' : 'execute_then_score');
    setStep(trace ? 2 : 1);
    setReliabilityMode(false);
    setTarget(''); setAdvancedTarget(undefined); setAgentName(''); setAgentHarness(undefined);
    setRefs([]); setError(''); setVisited(trace ? 2 : 1);
    resetTeam();
    skill.reset();
  }
  function selectAgent(id:string) {
    const chosen = agentChoices.find(item => item.id === id);
    if (id && (!chosen || chosen.disabled)) return;
    resetTeam();
    setAgentName(chosen?.name ?? '');
    setAgentHarness(chosen?.harness);
    setVisited(step); setError(''); benchmarkExperiment.resetPreparation();
    if (!traceMode) clearTraceSelections();
    setTarget(''); setAdvancedTarget(undefined);
  }
  const agentFields = <div className="min-w-0 space-y-2">
    <div className="grid items-start gap-3 sm:grid-cols-2">
      <label className="grid min-w-0 gap-1 text-sm">
        <span className="block">{t(k+'agent')}</span>
        <ChoiceSelect label={t(k+'agent')} className="w-full" value={agentAvailable ? activeAgent?.id : ''}
          placeholder={t(k+'selectAgent')} searchPlaceholder={t(k+'agentSearch')} emptyText={t(k+'noAgentMatch')}
          loading={agentLoading} disabled={!agentOptions.length} onValueChange={selectAgent} options={agentOptions} />
      </label>
      {!isBenchmark && agentAvailable && advancedTarget && <div className="min-w-0 space-y-1">
        {availableVersions?.error && <p role="alert" className="text-sm text-error">{availableVersions.error}</p>}
        {availableVersions?.versions ? <>
          <div className="flex items-end gap-2 [&>button]:h-9">
            <label className="grid min-w-0 flex-1 gap-1 text-sm">
              <span>{t('evaluation.agentVersions.version')}</span>
              <ChoiceSelect label={t('evaluation.agentVersions.version')} className="w-full" value={selectedAgentVersion?.revision ?? ''} onValueChange={revision => {
                const reference = availableVersions.versions?.find(item => item.revision === revision);
                setVersionChoice({ scope: versionScope, reference: reference ?? null });
              }}>
                <option value="">{t('evaluation.agentVersions.unrecorded')}</option>
                {selectedAgentVersion && !availableVersions.versions.some(item => item.revision === selectedAgentVersion.revision) &&
                  <option value={selectedAgentVersion.revision}>v{selectedAgentVersion.revision}</option>}
                {availableVersions.versions.map((item, index) => <option value={item.revision} key={item.revision}>
                  {index === 0 ? t('evaluation.agentVersions.latest', { version: item.revision }) : 'v' + item.revision}
                  {item.externalVersion ? ' · ' + item.externalVersion : ''}
                </option>)}
              </ChoiceSelect>
            </label>
            <AgentVersionRegistration key={versionScope} projectId={projectId} platform={advancedTarget.selection.platform}
              name={advancedTarget.selection.agent} onRegistered={version => {
                setVersionHistory({ scope: versionScope, versions: [version, ...(availableVersions.versions ?? [])
                  .filter(item => item.revision !== version.revision)] });
                setVersionChoice({ scope: versionScope, reference: version });
                setVisited(step);
              }} />
          </div>
          <p className="text-xs text-foreground-muted">{t('evaluation.agentVersions.experimentHelp')}</p>
        </> : !availableVersions?.error && <p role="status" className="text-xs text-foreground-muted">{t('common.loading')}</p>}
      </div>}
    </div>
    {agentLoading && <p role="status" className="text-xs text-foreground-muted">{t('evaluation.experimentParity.loadingAgents')}</p>}
    {noExecutionAgent && <p role="status" className="text-xs text-foreground-muted">
      {t(k + (specialDatasetsOnly ? 'specialDatasetsOnly' : 'noExecutionAgent'))}
    </p>}
    {deviceAgentError && <p role="alert" className="text-xs text-error">{deviceAgentError}</p>}
    {!agentLoading && !noExecutionAgent && agentName && !agentAvailable && <p className="text-xs text-warning">{t('evaluation.experimentForm.agentUnavailableForDataset')}</p>}
    {isBenchmark && step === 1 && benchmarkExperiment.targetError && <p role="alert" className="text-xs text-error">{evaluationPublicText(benchmarkExperiment.targetError)}</p>}
  </div>;
  const targetPanel = <div className="space-y-3">
    <ExperimentAdvancedTarget agents={deviceAgents} servers={serverTargets} scopedAgent={agentName} scopedHarness={selectedHarness}
      limits={limits} reliability={reliability} server={target} device={advancedTarget} onChange={(server, device) => {
        if (advancedTarget?.targetKey !== device?.targetKey ||
            advancedTarget?.selection.clientId !== device?.selection.clientId ||
            advancedTarget?.selection.platform !== device?.selection.platform ||
            advancedTarget?.selection.agent !== device?.selection.agent) {
          setTeamChoice('');
          setError('');
        }
        setTarget(server);
        setAdvancedTarget(device);
      }} concurrency={concurrency} onConcurrency={setConcurrency} timeout={timeout} onTimeout={setTimeoutInput} timeoutError={timeoutError} />
    {diagnostics.map((info, index) => <p key={index} className="text-xs text-foreground-muted">{info}</p>)}
  </div>;
  const configureSkill = <section className="space-y-3 border-t border-border pt-4 text-sm">
    {skill.trigger && <h3 className="font-semibold">{t(k+'skills')}</h3>}
    <SkillChoice projectId={projectId} optional={!skill.trigger} value={skill.asset} disabled={skill.disabled}
      onDisabledChange={skill.trigger ? undefined : off => { skill.setOff(off); setVisited(step); }}
      onChange={value => {
        if (!skill.trigger && skill.pin !== Boolean(value)) setConcurrency(undefined);
        skill.setAsset(value);
        setVisited(step); setRefs([]); setError('');
      }} />
    {skill.trigger && <>
      <p className="leading-relaxed text-foreground-secondary">{t(k+'triggerAgent')}</p>
      <label className="block">{t('evaluation.benchmarkExperimentForm.executionModel')}
        <ChoiceSelect label={t('evaluation.benchmarkExperimentForm.executionModel')} className="w-full" value={skill.model ?? ''} onValueChange={model => skill.setModel(model)}>
          {skill.target?.models.map(model => <option key={model} value={model}>{skill.modelLabel(model)}</option>)}
        </ChoiceSelect></label>
    </>}
    {skillError && (agentName || skill.trigger) && (validTimeout || skill.issue) &&
      <p role="status" className="text-xs text-warning">{skillError}</p>}
  </section>;
  const officialOnly = Boolean(official && !displayedEvaluators.length);
  // Keep a copied experiment's explicit scope even before the agent catalogue loads.
  const traceAgentId = agentName ? activeAgent?.id ?? experimentAgentKey(agentHarness, agentName) : '';
  const agentFilter = <ChoiceSelect label={t(k+'filterAgent')}
    value={traceAgentId} className="h-8 w-60 text-xs" searchPlaceholder={t(k+'agentSearch')}
    loading={!agents} onValueChange={selectAgent} emptyText={t(k+'noAgentMatch')}
    options={[
      { value: '', label: t(k+'allAgents') },
      ...(traceAgentId && !agentAvailable ? [{ value: traceAgentId, label: agentLabel }] : []),
      ...agentOptions,
    ]} />;
  const tracePanel = <section className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className={sectionTitle + ' min-w-0 truncate'}>
        {t(k + (annotate ? 'annotate' : 'traces'))}
      </h2>
      <label className="inline-flex cursor-pointer items-center gap-1.5 text-sm" title={t('evaluation.experimentAutomatic.watchHelp')}>
        <input type="checkbox" className="accent-primary" checked={mode === 'watch'}
          onChange={event => changeMode(event.target.checked ? 'watch' : 'score_only')} />
        {t(k+'watch')}
      </label>
      <div className="ml-auto inline-flex gap-1 rounded-lg border border-border p-1">
        <Button type="button" size="sm" variant={annotate ? 'ghost' : 'default'} onClick={() => setAnnotate(false)}>{t(k+'pickTrace')}</Button>
        <Button type="button" size="sm" variant={annotate ? 'default' : 'ghost'} disabled={!mappings.size || selectingTraces} className={mappings.size && selectingTraces ? 'disabled:opacity-100' : undefined}
          onClick={() => setAnnotate(true)}>{t(k+'annotate')} · {evaluationContext.referenceCount}/{selectedTraceIds.size}</Button>
      </div>
    </div>
    {!annotate && agentErrors.map((message, i) => <p role="alert" key={i} className="text-xs text-error">{message}</p>)}
    {annotate ? <TraceExpectedAnswers projectId={projectId} name={experimentNameText} agentName={traceSource?.agentName ?? ''} dataset={dataset}
      cases={referenceCases} datasets={assets.datasets} nextDatasetPage={assets.nextDatasetCursor}
      loadingDatasets={loadingDatasets} onLoadDatasets={() => void loadMoreDatasets()} mappings={mappings}
      onApply={updates => setMappings(previous => new Map([...previous, ...updates]))} />
    : <ExperimentTraceSelection allowSubagents agentFilter={agentFilter} onResetAgent={() => selectAgent('')}
      projectId={projectId} agentName={agentName} agentHarness={selectedHarness} traceAgentName={traceAgentName}
      filters={traceFilters} onFiltersChange={setTraceFilters}
      selectedIds={selectedTraceIds} pending={pendingTraces} batch={batchSelecting} onBatchChange={setBatchSelecting}
      onToggle={selectTrace} onClear={clearTraceSelections}
      renderBindings={dataset ? traces => <TraceCaseBindings key={dataset.id + '@' + dataset.revision}
        projectId={projectId} cases={dataset.cases} traces={traces} mappings={mappings}
        onChange={(id, value) => setMappings(previous => {
          const next = new Map(previous);
          if (value) next.set(id, value); else next.delete(id);
          return next;
        })} /> : undefined} />}
  </section>;
  const traceReady = Boolean(watch) || mappings.size > 0;
  const canAdvance = step === 1 ? !pendingImport && executionReady
    : step === 2 ? !pendingImport && (traceMode ? traceReady : Boolean(dataset && selectedExecutionCaseIds.size))
      : !evaluatorIssue;
  return <>
    <form onSubmit={submit} noValidate className="flex min-h-[550px] flex-col" style={{height:'calc(100dvh - 108px)'}}>
      <ExperimentStepper currentStep={step - firstStep + 1} availableThrough={Math.min(step, visited) - firstStep + 1} disabled={saving || checkingExecution}
        labels={(traceMode ? ['traces', 'metrics', 'confirm'] : ['mode', 'dataset', 'metrics', 'confirm']).map(key => t(k + key))}
        summaries={summaries.slice(firstStep - 1)} onNavigate={next => { setStep(next + firstStep - 1); setError(''); benchmarkExperiment.setError(''); }} />
      <fieldset disabled={saving || checkingDevice} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card">
        <div key={step} className={'min-h-0 flex-1 overflow-auto overscroll-contain ' +
          (step === 3 ? 'px-[15px] py-[13px]' : 'p-5')}>
          {step === firstStep && <div className={splitPane}>
            <aside className={sidePane}>
              <h2 className={sectionTitle}>{t(k+'modeHeading')}</h2>
              <FlowOption label={t(k+'run')} help={t(k+'runHelp')} active={!traceMode} onClick={() => changeSource(false)} />
              <FlowOption label={t(k+'review')} help={t(k+'reviewHelp')} active={traceMode} onClick={() => changeSource(true)} />
            </aside>
            {traceMode ? tracePanel : <section className="min-w-0 space-y-5">
                {!skill.trigger && agentFields}
                {!skill.trigger && agentAvailable && (isBenchmark
                  ? <div className="space-y-3">{benchmarkExperiment.executionFields}</div> : targetPanel)}
                {runModes && <div className="inline-flex flex-wrap items-center gap-3">
                  <span className="text-xs text-foreground-muted">{t('team.mode')}</span>
                  <select aria-label={t('team.mode')} className="rounded-lg border border-primary-border bg-card px-3 py-2 text-sm text-primary"
                    value={teamActive ? 'team' : 'single'} onChange={event => {
                      if (event.target.value === 'team' && runModes === 'team') { skill.reset(); setTeamMode(true); }
                      else resetTeam();
                      setError('');
                    }}>
                    <option value="single">{t('team.single')}</option>
                    <option value="team" disabled={runModes !== 'team'}>{t('team.cluster')}</option>
                  </select>
                  {runModes === 'single' && <span className="text-xs text-foreground-muted">{t('team.enterpriseHint')}</span>}
                </div>}
                {teamActive && <div className="space-y-3 rounded-lg border border-border p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    {(['swarm_skill', 'agent_group'] as const).map(kind => <Button key={kind} size="sm" type="button"
                      variant={teamKind === kind ? 'default' : 'outline'} aria-pressed={teamKind === kind}
                      onClick={() => { if (teamKind !== kind) { setTeamKind(kind); setTeamChoice(''); setError(''); } }}>
                      {t(kind === 'swarm_skill' ? 'team.skill' : 'team.group')}</Button>)}
                    <select className="min-w-0 max-w-full rounded-lg border border-input bg-background p-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                      aria-label={t(chooseTeam)} disabled={!teamOptions.length} value={selectedTeam ? teamChoice : ''}
                      onChange={event => { setTeamChoice(event.target.value); setError(''); }}>
                      <option value="">{t(chooseTeam)}</option>
                      {teamOptions.map(({ key, asset }) => <option key={key} value={key}>{asset.name} · {asset.version || t('team.unknown')}</option>)}
                    </select>
                  </div>
                  {teamSummary}
                  {selectedTeam?.roles && <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-foreground-muted">{t('team.planned')}</span>
                    {selectedTeam.roles.map(role => <span key={role.id} className="break-all rounded-md border border-border bg-card px-2 py-1">
                      {role.id}{role.skills.length ? ' → ' + role.skills.join(' · ') : ''}
                    </span>)}
                  </div>}
                  <p className="text-xs text-foreground-secondary" role="status">{t(teamHint)}</p>
                  {teamSync && teamSync.state !== 'failed' && teamSync.total !== undefined && (
                    <p className="text-xs text-foreground-secondary" role="status">
                      {t('team.partialCatalog', { count: teamOptions.length, total: teamSync.total })}
                    </p>
                  )}
                </div>}
                {!isBenchmark && !teamMode && configureSkill}
            </section>}
          </div>}
          {step === 2 && !traceMode && <DatasetCards rows={datasetRows} current={datasetId || pendingImport?.id}
            title={dataset?.name ?? selectedDataset?.name ?? pendingImport?.name}
            onBack={() => chooseDataset('')} onSelect={useCatalogDataset} onNew={setNewDataset}
            selected={<>
              {pendingImport && <p role="status" className="text-sm text-foreground-muted">
                {t(datasetStatus === 'retrying' ? 'evaluation.experimentDataset.state.retrying' : 'evaluation.experimentDataset.state.importing')}
              </p>}
              {datasetId && currentRevision && <div className="flex items-center gap-2 text-xs text-foreground-secondary">
                <span>{versionLabel}</span>
                {revisions && revisions.length > 1
                  ? <ChoiceSelect label={versionLabel} className="h-8 min-w-32 text-xs" value={currentRevision}
                      options={revisions.map((value, index) => ({ value, label: index === 0
                        ? t('evaluation.datasetParity.latestVersion', { revision: value }) : 'v' + value }))}
                      onValueChange={value => chooseDataset(datasetId, value)} />
                  : <span className="rounded bg-background-secondary px-2 py-1">v{currentRevision}</span>}
              </div>}
              {importedId && importedId === datasetId && <span role="status" className="text-xs text-success">{t('evaluation.experimentDataset.imported')}</span>}
              {datasetId && <Link href={datasetDetailHref(datasetId, { revision: currentRevision, fromExperiment: true })}
                target="_blank" rel="noopener" className="ml-auto shrink-0 text-xs text-primary hover:underline">
                {t('evaluation.experimentDataset.view')}
              </Link>}
            </>}
            more={assets.nextDatasetCursor && <Button type="button" variant="outline" size="sm" disabled={loadingDatasets}
              onClick={() => void loadMoreDatasets()}>{t('evaluation.experimentForm.loadMoreDatasets')}</Button>}
            footer={<>{datasetError && <p role="alert" className="text-xs text-error">{evaluationPublicText(datasetError)}</p>}
              {specialDatasetsOnly && <p className="text-xs text-foreground-muted">{t(k+'specialDatasetsOnly')}</p>}
              {skill.pin && !skill.trigger && <p className="text-xs text-foreground-muted">{t(k+'skillDataset')}</p>}</>}>
            {dataset?.description && <p className="line-clamp-2 break-words text-xs text-foreground-secondary" title={dataset.description}>{dataset.description}</p>}
            {dataset && !dataset.cases.length && <p className="text-xs text-warning">{t(k+'noCase')}</p>}
            {!dataset && !pendingImport && !datasetError && <p role="status" className="text-sm text-foreground-muted">{t('common.loading')}</p>}
            {skill.trigger && configureSkill}
            {reliabilityAvailable && <div className="space-y-3">
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" className="accent-primary" checked={reliabilityMode} onChange={event => {
                  setError(''); benchmarkExperiment.resetPreparation(); setRefs([]); setReliabilityMode(event.target.checked);
                }} />{t('evaluation.reliability.experimentType')}</label>
          {reliabilityMode && (
            <ReliabilityClassPicker
              catalog={reliabilityCatalog ?? null}
              error={reliabilityCatalogError}
              selected={reliabilityClasses}
              onChange={next => {
                setError(''); benchmarkExperiment.resetPreparation();
                setReliabilityClasses(next);
              }}
              selectedSubtypes={reliabilitySubtypes}
              onSubtypesChange={(key, next) => {
                setError(''); benchmarkExperiment.resetPreparation();
                setReliabilitySubtypes(previous => ({ ...previous, [key]: next }));
              }}
            />
          )}
            </div>}
        {mode === 'execute_then_score' && reliabilityPreviewSlots && (
          <div className="rounded-md border border-primary-subtle-border bg-primary-subtle px-3 py-2 text-xs text-foreground-secondary">
            {t('evaluation.reliability.runCountSummary', {
              tasks: selectedExecutionCaseIds.size,
              slots: reliabilityPreviewSlots.length,
              total: selectedExecutionCaseIds.size * reliabilityPreviewSlots.length,
            })}
          </div>
        )}
        {mode === 'execute_then_score' && dataset && <ExperimentExecutionCases key={datasetKey} cases={dataset.cases} reliability={reliability} faultModes={faultModes}
          benchmark={dataset.benchmark} selected={selectedExecutionCaseIds} onChange={setSelectedExecutionCaseIds} />}
          </DatasetCards>}
          {step === 3 && <>
            <ExperimentEvaluatorPicker key={metricRefresh} initialSearch={mode === 'watch' ? undefined : createdMetric} grouped evaluators={displayedEvaluators} selected={included} onChange={value => { setRefs(value); setError(''); }}
              official={official} names={isBenchmark ? new Map(benchmarkExperiment.customOptions?.map(item => [item.key,evaluationPublicText(item.name)])) : undefined}
              context={isBenchmark || skill.trigger ? undefined : evaluationContext} summary={[]}
              onNew={officialOnly || skill.trigger || isBenchmark && !benchmarkExperiment.supportsCustom || mode === 'watch' ? undefined : () => setNewMetric(true)} />
            {!isBenchmark && !skill.active && mode !== 'watch' &&
              <ExperimentEvaluatorSettings selected={selectedRefs} evaluators={evaluatorCards} value={evaluatorSettings}
                onChange={setEvaluatorSettings} uniform={uniform} onUniform={setUniform} />}
            {isBenchmark && benchmarkExperiment.customError && <p role="alert" className="text-xs text-error">{evaluationPublicText(benchmarkExperiment.customError)}</p>}
            {!skill.active && invalidSettings && <p role="alert" className="text-xs text-error">{t('evaluation.evaluatorRunSettings.invalid')}</p>}
          </>}
          {step === 4 && <ExperimentConfirmation manual={traceMode} cases={referenceCases} evidence={traceMode ? mappings : undefined}
            traceAgent={mixed || watch ? key => {
              const agent = selectedTraceInputs.get(key)?.agent;
              if (!agent) return;
              const choice = matchExperimentAgent(agentChoices, agent.agentName, agent.agentHarness);
              return evaluationPublicText(choice ? labelForAgent(choice) : agent.agentName);
            } : undefined}
            summary={[
          watch ? [t(k+'watchAgent'), 'allAgents' in watch ? t(k+'allAgents') : evaluationPublicText(agentLabel)] :
            skill.trigger ? [t(k+'modeLabel'), t(k+'triggerAnalysis')] :
            [t('evaluation.experimentList.agent'), evaluationPublicText(traceMode ? traceSourceLabel : agentLabel)],
          ...(skill.active && skill.asset ? [[t(k+'skillVersion'), skill.label!] as [string,string]] : []),
          ...(skill.trigger ? [[t('evaluation.benchmarkExperimentForm.executionModel'), skill.modelLabel(skill.model)] as [string,string]] : []),
          ...(dataset ? [[t('evaluation.experimentForm.datasetVersion'), dataset.name + ' · v' + dataset.revision] as [string,string]] : []),
          [t('evaluation.experimentWizard.traceSource'), sourceSummary],
          [t('evaluation.experimentWizard.expectedAnswers'), isBenchmark ? t('evaluation.benchmarkExperimentForm.hiddenReference')
            : evaluationContext.referenceCount + ' / ' + evaluationContext.caseCount],
          ...(reliabilityMode ? [[
            t('evaluation.reliability.perturbationTypes'),
            reliabilityClasses.map(key => reliabilityClassLabel(key, t)).join(t('evaluation.shared.listSeparator')) +
              (selectedReliabilityConditions.length
                ? ` (${selectedReliabilityConditions.map(name => reliabilityConditionLabel(name, undefined, t)).join(t('evaluation.shared.listSeparator'))})`
                : ''),
          ] as [string, string]] : []),
          ...(runModes ? [[t('team.mode'), t(teamActive ? 'team.cluster' : 'team.single')] as [string, string]] : []),
          ...(teamActive && selectedTeam ? [[t(teamKind === 'swarm_skill' ? 'team.skill' : 'team.group'),
            selectedTeam.name + ' · ' + (selectedTeam.version || t('team.unknown'))] as [string, string]] : []),
          ...(isBenchmark ? [
            [t('evaluation.experimentParity.hostAndModel'), evaluationPublicText([benchmarkExperiment.target?.hostname ||
              benchmarkExperiment.target?.name, benchmarkExperiment.model].filter(Boolean).join(' / ') || '—')] as [string, string],
            [t('evaluation.benchmarkExperimentForm.concurrency'), String(benchmarkExperiment.concurrency)] as [string, string],
            [benchmarkExperiment.timeoutLabel, benchmarkExperiment.timeoutDisplay] as [string, string],
          ] : []),
          ...(!isBenchmark && !skill.trigger && mode === 'execute_then_score' ? [[t('evaluation.benchmarkExperimentForm.concurrency'), String(concurrency)] as [string, string],
            [t('evaluation.benchmarkExperimentForm.agentTimeoutSeconds'), timeout] as [string, string],
            [t('evaluation.experimentForm.executionTarget'), advancedTarget?.targetKey ?? (target || '—')] as [string, string]] : []),
          ...(!isBenchmark && !skill.trigger && mode === 'execute_then_score' && advancedTarget ? [[t('evaluation.experimentParity.hostAndModel'),
            t('evaluation.experimentParity.hostModelValue', {
              host: selectedDevice?.hostname || selectedDevice?.host || advancedTarget.selection.clientId,
              platform: advancedTarget.selection.platform,
              model: advancedTarget.selection.model || t('evaluation.experimentAdvancedTarget.deviceDefault'),
            })] as [string, string]] : []),
          ...(!skill.trigger && !isBenchmark && mode === 'execute_then_score' && selectedAgentVersion ? [[t('evaluation.agentVersions.version'),
            'v' + selectedAgentVersion.revision] as [string, string]] : []),
              [t(k+'metrics'), evaluatorNames.join(' · ')],
            ]}>
          <label className="block">
            <span style={wizardLabel}>{t('evaluation.experimentForm.experimentName')}</span>
            <input name="name" style={wizardField} required maxLength={100} value={experimentNameText}
              placeholder={t('evaluation.experimentParity.namePlaceholder')} onChange={event => setName(event.target.value)} />
          </label>
          {watch && <p className="text-xs leading-relaxed text-foreground-muted">{t(k+'watchScopeHelp', { max: maxExperimentCases })}</p>}
          </ExperimentConfirmation>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
          <div className="mr-auto max-h-28 max-w-[72%] overflow-auto break-words text-xs">
            {checkingGrading && <p role="status" className="text-foreground-muted">{t('evaluation.verifier.preparing')}</p>}
            {step > 1 && teamMode && (teamSync?.state === 'cached' || teamSync?.state === 'failed' || deviceAgentError
              ? <p role="status" className="text-foreground-secondary">{t(teamHint)}</p>
              : !selectedTeam && <p role="alert" className="text-error">{t('team.reselect')}</p>)}
            {teamActive && selectedTeam && (step === 2 || (step > 2 && shortage > 0)) && teamSummary}
            {step === 4 && missingChecks && <p role="alert" className="text-xs text-error">{checksMessage}</p>}
            {localizedError && <p role="alert" className="text-error">{localizedError}</p>}
            {step === 2 && isBenchmark && (!localizedError || checkingExecution) && benchmarkExperiment.preparationStatus}
            {savedId && localizedError && <Link className="text-primary hover:underline" href={'/experiments/' + encodeURIComponent(savedId)}>{t('evaluation.experimentList.openDraft')}</Link>}
          </div>
          {step === firstStep ? <Button size="sm" variant="outline" asChild><Link href="/experiments">{t('common.cancel')}</Link></Button>
            : <Button type="button" size="sm" variant="outline" disabled={checkingExecution}
              onClick={() => { setError(''); benchmarkExperiment.setError(''); setStep(value => value - 1); }}>{t('evaluation.experimentWizard.previous')}</Button>}
          {step < 4 ? <Button key="advance" type="button" size="sm" className={canAdvance && selectingTraces ? 'min-w-20 disabled:opacity-100' : 'min-w-20'} onClick={nextStep}
            disabled={!canAdvance || teamBlocked || selectingTraces || checkingExecution}>
            {checkingDevice ? t(k + 'checkingDevice') : step === 2 && benchmarkExperiment.checking ? t('evaluation.benchmarkExperimentForm.checkingEnvironment') : t(k+'next')}</Button>
            : <Button key="submit" type="submit" size="sm" disabled={saving || checkingDevice || teamBlocked || missingChecks || Boolean(evaluatorIssue) || !experimentNameText.trim()}>
              {checkingDevice ? t(k + 'checkingDevice') : saving ? t('evaluation.experimentForm.creating') : t('evaluation.experimentWizard.startExperiment')}</Button>}
        </div>
      </fieldset>
    </form>
    {newDataset && <ExperimentAssetCreator projectId={projectId} source={newDataset} initialSkill={skill.asset} onClose={() => setNewDataset(undefined)}
      onSaved={item => {
        setAssets(previous => previous && ({ ...previous, datasets:[item,...previous.datasets.filter(d => d.id !== item.id)] }));
        chooseDataset(item.id); setDataset(item); setNewDataset(undefined);
      }} />}
    {newMetric && <ExperimentEvaluatorCreator projectId={projectId} onClose={() => setNewMetric(false)}
      onSaved={name => { setCreatedMetric(name); refreshMetrics(n => n + 1); setNewMetric(false); }} />}
  </>;
}

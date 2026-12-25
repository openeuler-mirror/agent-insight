'use client';

import { availableTeams, teamCheckList, teamAssetHint } from '@/lib/modules/evaluation/experiment-score';
import { datasetDetailHref } from '@/lib/modules/evaluation/dataset-presentation';
import { requestUuid } from '@/lib/shared/client/request-uuid';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ExperimentAdvancedTarget } from './ExperimentAdvancedTarget';
import { experimentTracePeriod, type ExperimentTraceFilters } from '@/lib/modules/evaluation/experiment-trace-source';
import { ExperimentTraceSelection, type ExperimentTraceChoice } from './ExperimentTraceSelection';
import { ExperimentExecutionCases } from './ExperimentExecutionCases';
import { createEvaluationRequests, mergeExperimentAgents, type DeviceSelection, type ExperimentAgent } from '@/lib/api/modules/evaluation/evaluation-requests';
import { ExperimentStepper, experimentSteps } from './ExperimentStepper';
import { ExperimentEvaluatorPicker, ExperimentEvaluatorSettings, selectedRunOverrides, supportsAttempts, type AttemptSettings } from './ExperimentEvaluatorPicker';
import { useBenchmarkExperiment } from './BenchmarkExperimentForm';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { ordinaryExecutionLimits, legacyExecutionTimeoutSeconds } from '@/lib/api/modules/evaluation/evaluation';
import { experimentAgentChoices, experimentRunModes, experimentTraceFilters, isEnterpriseExperimentTarget, isOpenCodeRuntime, matchExperimentAgent } from '@/lib/modules/evaluation/experiment-agent-choices';
import { DatasetExpectedAnswers, TraceExpectedAnswers } from './ExperimentExpectedAnswers';
import { useInsightRead } from '../../shared/feedback/InsightReadState';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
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
import { automaticTraceSource, defaultExperimentName, type AutomaticExperimentMode } from '@/lib/modules/evaluation/experiment-automatic';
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
const selectStyle = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground';
type ExperimentMode = 'score_only' | 'execute_then_score' | AutomaticExperimentMode;
const maxExperimentCases = 100;
const modeLabels: Record<ExperimentMode, string> = {
  score_only: 'evaluation.experimentForm.scoreExistingTraces',
  execute_then_score: 'evaluation.experimentForm.runAndScore',
  watch: 'evaluation.experimentAutomatic.watch',
  comparison: 'evaluation.experimentAutomatic.comparison',
};
const nativeWatchEvaluators: EvaluatorDescriptor[] = [
  { key: 'preset-agent-trace-quality', version: '1.0.0', required: ['trajectory'] },
  { key: 'preset-agent-task-completion', version: '1.0.0', required: ['trajectory'] },
];

function automaticEvaluators(mode: AutomaticExperimentMode, evaluators: EvaluatorDescriptor[], hasDataset: boolean) {
  const judges = mode === 'watch' ? nativeWatchEvaluators : [nativeWatchEvaluators[1]];
  if (mode === 'watch') {
    return judges.map(judge => evaluators.find(candidate => candidate.key === judge.key && candidate.version === judge.version) ?? judge);
  }
  const eligible = evaluators.filter(item =>
    item.key === judges[0].key && item.version === judges[0].version ||
    !item.required.includes('trajectory') && (hasDataset || !item.required.includes('reference')));
  return eligible.some(item => item.key === judges[0].key && item.version === judges[0].version) ? eligible : [...eligible, ...judges];
}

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
          <label htmlFor={traceInputId}>Trace</label>
          <select id={traceInputId} className={selectStyle} value={executionId} onChange={event => {
            setExecutionId(event.target.value);
            setDetail(undefined);
            setSpanId('');
            setError('');
            setLoading(Boolean(event.target.value));
            onChange();
          }}>
            <option value="">{t('evaluation.experimentForm.noTrace')}</option>
            {executionId && !traces.some(trace => (trace.executionId ?? trace.traceId) === executionId) &&
              <option value={executionId}>{executionId}</option>}
            {traces.map(trace => <option key={trace.executionId ?? trace.traceId} value={trace.executionId ?? trace.traceId}>{trace.name} · {trace.executionId ?? trace.traceId}</option>)}
          </select>
        </div>
        <div className="space-y-1 text-sm">
          <label htmlFor={spanInputId}>{t('evaluation.experimentForm.outputSpan')}</label>
          <select id={spanInputId} className={selectStyle} value={spanId} disabled={!spans.length} onChange={event => {
            const id = event.target.value;
            setSpanId(id);
            onChange(id && detail ? { caseId: item.id || executionId, traceId, revision: detail.revision, spanId: id, ...(executionSpanId && { executionSpanId }) } : undefined);
          }}>
            <option value="">{loading ? t('evaluation.experimentForm.loading') : t('evaluation.experimentForm.selectAnOutput')}</option>
            {spans.map(span => <option key={span.spanId} value={span.spanId}>{span.name} · {span.spanId}</option>)}
          </select>
        </div>
      </div>
      {error && <p role="alert" className="break-words text-sm text-error">{error}</p>}
      {detail && !spans.length && <p className="text-xs text-foreground-muted">{t('evaluation.experimentForm.thisTraceHasNoOutputSpans')}</p>}
      {preview !== undefined && <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-background-secondary p-2 text-xs">{preview}</pre>}
    </li>
  );
}


export function ExperimentForm({ projectId, initialDataset, source }: {
  projectId: string;
  initialDataset?: { id: string; revision?: string };
  source?: Experiment;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const plan = source?.plan;
  const initialWatch = plan?.mode === 'score_only' ? plan.watch : undefined;
  const initialComparison = plan?.mode === 'score_only' ? plan.comparison : undefined;
  const initialSourceAgent = plan?.mode === 'score_only' ? plan.sourceAgent : undefined;
  const initialEvidence = plan?.mode === 'score_only' && !initialComparison ? plan.evidence : [];
  const initialDevice = plan?.mode === 'device_execute_then_score'
    ? { targetKey: plan.executionTarget, selection: plan.deviceSelection } : undefined;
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
  const initialServerTarget = plan?.mode === 'execute_then_score' ? plan.executionTarget : undefined;
  const initialAgent = initialWatch?.agentName ?? initialComparison?.agentName ?? initialSourceAgent?.agentName ?? initialDevice?.selection.agent ??
    (plan?.mode === 'benchmark' ? plan.agent : source?.listSummary?.agentName) ?? initialServerTarget ?? '';
  const [agentName, setAgentName] = useState(initialAgent);
  const [agentHarness, setAgentHarness] = useState(initialWatch?.agentHarness ?? initialComparison?.agentHarness ?? initialSourceAgent?.agentHarness ??
    initialDevice?.selection.platform ?? (plan?.mode === 'benchmark' ? plan.platform : undefined));
  const [step, setStep] = useState(1);
  const [visited, setVisited] = useState(1);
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
  const [datasetMenuOpen, setDatasetMenuOpen] = useState(false);
  const [datasetQuery, setDatasetQuery] = useState('');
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
  const [normalMode, setMode] = useState<ExperimentMode>(initialWatch ? 'watch' : initialComparison ? 'comparison'
    : plan ? (plan.mode === 'execute_then_score' || plan.mode === 'device_execute_then_score' ? 'execute_then_score' : 'score_only')
      : initialDataset?.id ? 'execute_then_score' : 'score_only');
  const mode = isBenchmark ? 'execute_then_score' : normalMode;
  const [modelA, setModelA] = useState(initialComparison?.modelA ?? '');
  const [modelB, setModelB] = useState(initialComparison?.modelB ?? '');
  const modelOptionsId = useId();
  const [modelOptions, setModelOptions] = useState<{ agentName: string; models: readonly string[] }>();
  const [refs, setRefs] = useState<EvaluatorRef[]>(plan?.mode === 'benchmark' ? plan.additionalEvaluators ?? [] : plan?.evaluators ?? []);
  const [uniform, setUniform] = useState<AttemptSettings | undefined>(plan && plan.mode !== 'benchmark' ? plan.evaluatorDefaults : undefined);
  const [evaluatorSettings, setEvaluatorSettings] = useState<readonly EvaluatorRunSettings[]>(plan && plan.mode !== 'benchmark' ? plan.evaluatorSettings ?? [] : []);
  const [target, setTarget] = useState(initialServerTarget ?? '');
  const ordinaryPlan = plan?.mode === 'device_execute_then_score' || plan?.mode === 'execute_then_score' ? plan : undefined;
  const limits = assets?.limits ?? ordinaryExecutionLimits;
  const [editedConcurrency, setConcurrency] = useState(ordinaryPlan ? ordinaryPlan.concurrency ?? 1 : undefined);
  const [editedTimeout, setTimeoutInput] = useState(ordinaryPlan ? String(ordinaryPlan.agentTimeoutSeconds ?? legacyExecutionTimeoutSeconds) : undefined);
  const concurrency = editedConcurrency ?? limits.defaultConcurrency;
  const timeout = editedTimeout ?? String(limits.defaultTimeoutSeconds);
  const agentTimeoutSeconds = Number(timeout);
  const validRunLimits = Number.isInteger(concurrency) && concurrency >= 1 && concurrency <= limits.maxConcurrency &&
    Number.isInteger(agentTimeoutSeconds) && agentTimeoutSeconds >= limits.minTimeoutSeconds && agentTimeoutSeconds <= limits.maxTimeoutSeconds;
  const [advancedTarget, setAdvancedTarget] = useState<{ targetKey: string; selection: DeviceSelection } | undefined>(initialDevice);
  const [versionChoice, setVersionChoice] = useState<{ scope: string; reference: AgentEvaluationVersionRef | null } | undefined>(
    plan?.mode === 'device_execute_then_score' && plan.agentVersion
      ? { scope: JSON.stringify([projectId, plan.deviceSelection.platform, plan.deviceSelection.agent]), reference: plan.agentVersion }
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
  const [selectedTraceInputs, setSelectedTraceInputs] = useState<ReadonlyMap<string, { input?: string; taskId?: string }>>(() => new Map());
  const [selectingTraces, setSelectingTraces] = useState(0);
  const traceSelections = useRef(new Map<string, AbortController>());
  const [mappings, setMappings] = useState<ReadonlyMap<string, ExperimentEvidence>>(() => new Map(initialEvidence.map(value => [value.caseId, value])));
  const [error, setError] = useState('');
  const [datasetError, setDatasetError] = useState('');
  const [loadingDatasets, setLoadingDatasets] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingGrading, setCheckingGrading] = useState(false);
  const [savedId, setSavedId] = useState<string>();
  const creation = useRef<{ content: string; key: string; startKey: string }>(undefined);
  const pending = useRef<AbortController>(undefined);
  const datasetsRequest = useRef<AbortController>(undefined);
  const importRequest = useRef<AbortController>(undefined);
  const manualTraceSelection = mode === 'score_only' || mode === 'watch';
  const eligibleEvaluators = assets
    ? mode === 'watch' || mode === 'comparison' ? automaticEvaluators(mode, assets.evaluators, Boolean(dataset)) : assets.evaluators
    : [];
  const selectedRefs = mode === 'watch' || mode === 'comparison' ? refs.filter(ref => eligibleEvaluators.some(item =>
    item.key === ref.key && item.version === ref.version)) : refs;
  const datasetKey = dataset ? dataset.id + '@' + dataset.revision : '';
  const reliability = dataset?.datasetKind === 'reliability';
  const readFaultModes = useCallback((signal: AbortSignal) => benchmark.faultModes(projectId, undefined, signal), [projectId]);
  const faultModes = useInsightRead(readFaultModes, reliability)?.data?.items;
  const savedCaseIds = datasetKey === (plan?.dataset ? plan.dataset.id + '@' + plan.dataset.revision : '') ? initialCaseIds : undefined;
  const selectedExecutionCaseIds = useMemo<ReadonlySet<string>>(() => executionCaseSelection?.datasetKey === datasetKey
    ? executionCaseSelection.ids : new Set(savedCaseIds ?? (isBenchmark ? [] : dataset?.cases.map(item => item.id))), [datasetKey, dataset, executionCaseSelection, savedCaseIds, isBenchmark]);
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
    projectId, dataset: dataset?.datasetKind === 'benchmark' ? dataset : undefined,
    evaluators: assets?.evaluators ?? [], step, agent: agentName, agentHarness, caseIds: selectedExecutionCaseIds,
    initialPlan: plan?.mode === 'benchmark' && datasetId === plan.dataset.id ? plan : undefined,
    reliability: reliabilitySelection,
    onReady: onBenchmarkReady,
  });
  const allServerTargets = dataset?.datasetKind === 'reliability' ? [] : (assets?.targets ?? []).filter(item => item.key !== 'device');
  const benchmarkAdapter = dataset?.benchmark?.adapterKey ??
    (plan?.mode === 'benchmark' && datasetId === plan.dataset.id ? plan.adapterKey : undefined);
  const harborAgentChoices = isBenchmark && (!benchmarkAdapter || benchmarkAdapter === 'harbor');
  const agentChoices = experimentAgentChoices(agents, isBenchmark, benchmarkExperiment.targets,
    { harbor: harborAgentChoices, reliabilityOnly: reliabilityMode });
  const legacyHarborAgent = harborAgentChoices && isOpenCodeRuntime(agentName, agentHarness);
  const showSavedAgent = Boolean(agentName && !legacyHarborAgent);
  const activeAgent = matchExperimentAgent(agentChoices, agentName, agentHarness);
  const selectedHarness = activeAgent?.harness ?? agentHarness;
  const serverTargets = allServerTargets.filter(item => item.key === agentName || (item.key === initialServerTarget && agentName === initialAgent));
  const traceAgentName = activeAgent ? activeAgent.traceAgentName :
    [initialWatch, initialComparison, initialSourceAgent].find(agent => agent?.agentName === agentName)?.traceAgentName;
  const agentScope = { agentHarness: selectedHarness, traceAgentName };
  const automatic = mode === 'watch' || mode === 'comparison' ? automaticTraceSource(mode, agentName, modelA, modelB, agentScope) : undefined;
  const modelScope = JSON.stringify([agentName, selectedHarness, traceAgentName]);
  const agentLabel = activeAgent ? labelForAgent(activeAgent) : agentName;
  const selectedDevice = agents?.flatMap(item => item.targets).find(item => item.clientId === advancedTarget?.selection.clientId &&
    item.targetKey === advancedTarget.targetKey && item.platform === advancedTarget.selection.platform && item.agent === advancedTarget.selection.agent);
  function labelForAgent(agent: NonNullable<typeof activeAgent>) {
    if (!agent.harness) return isBenchmark ? agent.label : t('evaluation.experimentForm.agentWithHarness', {
      agent: agent.label, harness: t('evaluation.experimentForm.unknownHarness'),
    });
    const harnesses: Record<string, string> = { opencode: 'OpenCode', xiaoo: 'xiaoO', openjiuwen: 'JiuwenSwarm' };
    const enterprise = isEnterpriseExperimentTarget({ agent: agent.name, platform: agent.harness });
    const harness = enterprise ? 'JiuwenSwarm Enterprise' : harnesses[agent.harness] || agent.harness;
    return t('evaluation.experimentForm.agentWithHarness', { agent: agent.label, harness });
  }
  const localizedError = isBenchmark ? evaluationPublicText(error || benchmarkExperiment.error) : error;
  const referenceCases = dataset ? dataset.cases.filter(item =>
    mode === 'execute_then_score' ? selectedExecutionCaseIds.has(item.id) : mode === 'comparison' || mappings.has(item.id))
    : [...mappings.values()].map(item => ({
      id: item.caseId, input: selectedTraceInputs.get(item.caseId)?.input ?? item.caseId, expectedOutput: '',
    }));
  const step4Context = evaluatorSelectionContext({
    mode, allowTrajectory: mode !== 'execute_then_score' || Boolean(advancedTarget), datasetKind: dataset?.datasetKind,
    cases: referenceCases, mappings,
  });
  const step4Evaluators = assets ? [...assets.evaluators, ...eligibleEvaluators.filter(candidate =>
    !assets.evaluators.some(item => item.key === candidate.key && item.version === candidate.version))] : [];
  const runModes = experimentRunModes(agentName, selectedHarness, mode, isBenchmark);
  const teamActive = teamMode && runModes === 'team';
  const teamDevice = teamActive && selectedDevice && selectedDevice.agent === agentName && isEnterpriseExperimentTarget(selectedDevice)
    ? selectedDevice : undefined;
  const chooseTeam = teamKind === 'swarm_skill' ? 'team.chooseSkill' : 'team.chooseGroup';
  const teamOptions = (teamDevice?.teamAssets ?? []).filter(a => a.kind === teamKind).map(asset => ({
    asset, key: JSON.stringify([teamDevice?.clientId, teamDevice?.agent, asset.kind, asset.name, asset.version, asset.roles]),
  }));
  const selectedTeam = teamOptions.find(item => item.key === teamChoice)?.asset;
  const seats = availableTeams(teamDevice?.teamQuota);
  const capacityShort = seats !== undefined && seats < selectedExecutionCaseIds.size;
  const teamBlocked = teamActive && (!selectedTeam || capacityShort);
  const checkTeamMembers = teamActive && selectedRefs.some(ref => ref.key === 'preset-team-checks');
  const missingChecks = useMemo(() => checkTeamMembers && !!dataset?.cases.some(row =>
    selectedExecutionCaseIds.has(row.id) && !teamCheckList(row.trajectory)),
    [checkTeamMembers, dataset, selectedExecutionCaseIds]);
  const teamSummary = t('team.required') + ' ' + selectedExecutionCaseIds.size + ' · ' + (seats === undefined
    ? t('team.unknownQuota') : t('team.seats') + ' ' + seats + ' / ' + teamDevice?.teamQuota?.limit);
  const step4Issue = selectedEvaluatorIssue(step4Evaluators, selectedRefs, step4Context);
  const activeSettings = mode === 'watch' ? [] : selectedRunOverrides(selectedRefs, step4Evaluators, evaluatorSettings);
  const defaults = mode !== 'watch' && step4Evaluators.some(card => supportsAttempts(card) && selectedRefs.some(ref => ref.key === card.key && ref.version === card.version)) ? uniform : undefined;
  const invalidSettings = (defaults && (defaults.timeoutSeconds === undefined || defaults.maxRetries === undefined)) ||
    [...activeSettings, ...(defaults ? [{ ...defaults, matching: undefined }] : [])].some(({ timeoutSeconds, maxRetries, matching }) =>
    (timeoutSeconds !== undefined && (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30 || timeoutSeconds > 3600)) ||
    (maxRetries !== undefined && (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3)) ||
    Object.values(matching ?? {}).some(value => typeof value === 'number' && (!Number.isInteger(value) || value < 0 || value > 100)));
  const observedModels = modelOptions?.agentName === modelScope ? modelOptions.models : [];

  function setSelectedExecutionCaseIds(next: ReadonlySet<string> | ((previous: ReadonlySet<string>) => ReadonlySet<string>)) {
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
    if (step !== 4 || isBenchmark) return;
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
  }, [projectId, step, isBenchmark]);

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

  const pollAgents = (step <= 2 || teamActive) && !benchmarkExperiment.checking;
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
    api.get(projectId, datasetId, revision, active.signal).then(item => {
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
          setMode(previous => previous === 'comparison' ? previous : 'execute_then_score');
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
  }, [projectId, pendingImport, datasetMenuOpen, t]);

  useEffect(() => {
    if (mode !== 'comparison' || !agentName) return;
    const active = new AbortController();
    requests.traces(projectId, experimentTraceFilters({ agentName, agentHarness: selectedHarness, traceAgentName }), undefined, active.signal).then(page => {
      if (!active.signal.aborted) setModelOptions({
        agentName: modelScope, models: [...new Set(page.items.flatMap(trace => trace.model ? [trace.model] : []))].sort(),
      });
    }).catch(() => {
      if (!active.signal.aborted) setModelOptions({ agentName: modelScope, models: [] });
    });
    return () => active.abort();
  }, [projectId, mode, agentName, selectedHarness, traceAgentName, modelScope]);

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
    setSelectingTraces(0);
    setMappings(new Map());
    setSelectedTraceInputs(new Map());
  }

  async function selectTrace(executionId: string, taskInput?: string, batchSignal?: AbortSignal, taskId?: string): Promise<boolean> {
    if (batchSignal?.aborted) return false;
    if (mappings.has(executionId)) {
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
    if (traceSelections.current.has(executionId)) return false;
    if (mappings.size + traceSelections.current.size >= maxExperimentCases) {
      setError(t('evaluation.experimentForm.tooManyTraces'));
      return false;
    }

    const active = new AbortController();
    const signal = batchSignal ? AbortSignal.any([active.signal, batchSignal]) : active.signal;
    traceSelections.current.set(executionId, active);
    setSelectingTraces(traceSelections.current.size);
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
      setSelectedTraceInputs(previous => new Map(previous).set(executionId, { input: taskInput, taskId: executionSpanId ? undefined : taskId }));
      return true;
    } catch (failure) {
      if (!signal.aborted) setError(errorMessage(failure));
      return false;
    } finally {
      if (traceSelections.current.get(executionId) === active) {
        traceSelections.current.delete(executionId);
        setSelectingTraces(traceSelections.current.size);
      }
    }
  }

  function resetTeam() {
    setTeamMode(false);
    setTeamChoice('');
    setTeamKind('swarm_skill');
    if (teamMode) setRefs(previous => previous.filter(ref => ref.key !== 'preset-team-checks'));
  }

  function changeMode(next: ExperimentMode) {
    if (isBenchmark || next === mode) return;
    if (next === 'comparison' || (next === 'watch' && datasetId)) {
      clearTraceSelections();
    }
    setError('');
    resetTeam();
    setMode(next);
    if (next === 'watch') {
      setDatasetId('');
      setDataset(undefined);
      setPinnedRevision(undefined);
      setDatasetError('');
    }
  }

  const serverTargetSelected = serverTargets.some(item => item.key === target);
  const reusingServerTarget = mode === 'execute_then_score' && !isBenchmark && agentName === initialAgent &&
    target === initialServerTarget && serverTargetSelected;
  const selectedModel = advancedTarget?.selection.model;
  const needsConversationDevice = mode === 'execute_then_score' && !isBenchmark && dataset?.datasetKind !== 'reliability' &&
    dataset?.cases.some(row => selectedExecutionCaseIds.has(row.id) && Array.isArray(row.values.turns) && row.values.turns.length > 1);
  const conversationUnavailable = needsConversationDevice && !selectedDevice?.supportsMultiTurn;
  const deviceTargetSelected = Boolean(selectedDevice &&
    (dataset?.datasetKind === 'reliability' ? selectedDevice.supportsFaultInjection : selectedDevice.supportsGenericTrace) &&
    (!selectedModel || selectedDevice.models.some(item => item.id === selectedModel)));
  const designIssue = !experimentNameText.trim() ? 'evaluation.experimentForm.enterAnExperimentName'
    : !agentName.trim() || (!activeAgent && agents && agentHarness === undefined && !reusingServerTarget) ? 'evaluation.experimentAutomatic.selectAgent'
      : datasetId && dataset?.id !== datasetId ? 'evaluation.experimentForm.selectADataset'
        : isBenchmark && dataset?.benchmark?.status !== 'ready' ? 'evaluation.benchmarkExperimentForm.theDatasetIsNotReady'
          : reliabilityMode && (!reliabilityCatalog || reliabilityClasses.length === 0) ? 'evaluation.reliability.selectClassRequired'
            : (isBenchmark && (activeAgent?.disabled || !activeAgent))
              ? (reliabilityMode ? 'evaluation.reliability.unsupportedAgent' : 'evaluation.experimentForm.agentUnavailableForDataset')
              : undefined;

  function nextStep() {
    if (pendingImport) return;
    if (step === 1 && designIssue) {
      setError(t(designIssue));
      return;
    }
    if ((step === 1 && mode === 'comparison' || step === 2) && automatic?.error) {
      setError(t('evaluation.experimentAutomatic.' + automatic.error));
      return;
    }
    if (step === 2 && mode === 'execute_then_score' && !isBenchmark && !validRunLimits) {
      setError(t('evaluation.experimentForm.invalidExecutionLimits', { max: limits.maxConcurrency, minTimeout: limits.minTimeoutSeconds, maxTimeout: limits.maxTimeoutSeconds }));
      return;
    }
    if (step === 2 && mode === 'score_only' && !mappings.size) {
      setError(t('evaluation.experimentForm.selectTraceOutputsForToCases'));
      return;
    }
    if (step === 2 && teamBlocked) {
      setError(t(capacityShort ? 'team.capacityShort' : chooseTeam));
      return;
    }
    if (step === 2 && conversationUnavailable) {
      setError(t('evaluation.experimentForm.multiTurnDeviceRequired'));
      return;
    }
    if (step === 2 && mode === 'execute_then_score' && !isBenchmark && advancedTarget && !deviceTargetSelected) {
      setError(t('evaluation.experimentForm.selectAnExecutionTargetAndA'));
      return;
    }
    if (step === 2 && isBenchmark) {
      if (!benchmarkExperiment.continueAfterPreparation()) return;
      onBenchmarkReady();
      return;
    }
    if (step === 2 && mode === 'execute_then_score' && (!dataset || !serverTargetSelected && !deviceTargetSelected)) {
      setError(t(dataset ? 'evaluation.experimentForm.selectAnExecutionTarget' : 'evaluation.experimentForm.selectADataset'));
      return;
    }
    if (step === 2 && mode === 'execute_then_score' &&
        (!selectedExecutionCaseIds.size || selectedExecutionCaseIds.size > maxExperimentCases)) {
      setError(t('evaluation.experimentParity.selectExecutionCases', { max: maxExperimentCases }));
      return;
    }
    setError('');
    setVisited(value => Math.max(value, step + 1));
    setStep(step + 1);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pendingImport) return;
    if (pending.current) return;
    if (step < 4) { nextStep(); return; }
    if (missingChecks) { setError(t('team.missingChecks')); return; }
    if (teamBlocked) { setError(t(capacityShort ? 'team.capacityShort' : chooseTeam)); return; }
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
    if (!selectedRefs.length) {
      setError(t('evaluation.experimentForm.selectAnEvaluator'));
      return;
    }
    if (step4Issue) {
      setError(t('evaluation.experimentParity.gate.' + step4Issue.code, {
        missing: step4Issue.missing ?? 0, total: step4Issue.total ?? 0,
      }));
      return;
    }
    if (automatic?.error) {
      setError(t('evaluation.experimentAutomatic.' + automatic.error));
      return;
    }
    if (datasetId && dataset?.id !== datasetId) {
      setError(t('evaluation.experimentForm.selectADataset'));
      return;
    }
    const evidence = dataset ? dataset.cases.flatMap(item => {
      const selected = mappings.get(item.id);
      return selected ? [selected] : [];
    }) : [...mappings.values()];
    if (mode === 'score_only' && (evidence.length < 1 || evidence.length > maxExperimentCases)) {
      setError(t('evaluation.experimentForm.selectTraceOutputsForToCases'));
      return;
    }
    if (mode === 'execute_then_score' && !validRunLimits) {
      setError(t('evaluation.experimentForm.invalidExecutionLimits', { max: limits.maxConcurrency, minTimeout: limits.minTimeoutSeconds, maxTimeout: limits.maxTimeoutSeconds }));
      return;
    }
    if (conversationUnavailable) {
      setError(t('evaluation.experimentForm.multiTurnDeviceRequired'));
      return;
    }
    if (mode === 'execute_then_score' && (!dataset || (!deviceTargetSelected && !serverTargetSelected))) {
      setError(t('evaluation.experimentForm.selectAnExecutionTargetAndA'));
      return;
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
    if (automatic?.watch) {
      nextPlan = { mode: 'score_only', evaluators: selectedRefs, evidence, watch: automatic.watch };
    } else if (automatic?.comparison) {
      nextPlan = { mode: 'score_only', evaluators: selectedRefs, evidence: [], comparison: automatic.comparison, ...(asset && { dataset: asset }) };
    } else if (mode === 'score_only') {
      nextPlan = { mode, evaluators: selectedRefs, evidence, ...(asset && { dataset: asset }),
        ...(agentName && { sourceAgent: { agentName, ...agentScope } }) };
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
    await saveExperiment({ name: experimentName, plan: { ...nextPlan,
      ...(activeSettings.length && { evaluatorSettings: activeSettings }), ...(defaults && { evaluatorDefaults: defaults }),
    } });
  }

  async function saveExperiment(draft: ExperimentDraft) {
    const content = JSON.stringify(draft);
    if (creation.current?.content !== content) creation.current = { content, key: requestUuid(), startKey: requestUuid() };
    const active = new AbortController();
    pending.current = active;
    setSaving(true);
    try {
      const saved = await api.createExperiment(projectId, draft, creation.current.key, active.signal);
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

  function chooseDataset(nextDatasetId: string) {
    if (nextDatasetId && nextDatasetId === datasetId && !pendingImport) {
      setDatasetMenuOpen(false);
      return;
    }
    resetTeam();
    benchmarkExperiment.resetDataset();
    setVisited(1);
    setError('');
    importRequest.current?.abort();
    setDatasetMenuOpen(false);
    setDataset(undefined);
    setDatasetError('');
    setPendingImport(undefined);
    setImportedId(undefined);
    setExecutionCaseSelection(undefined);
    clearTraceSelections();
    setTarget('');
    setAdvancedTarget(undefined);
    setPinnedRevision(undefined);
    setRefs([]);
    setDatasetId(nextDatasetId);
    if (normalMode !== 'comparison') setMode(nextDatasetId ? 'execute_then_score' : 'score_only');
  }
  const datasetRows = [
    ...assets.datasets.map(item => ({ id: item.id, name: item.name, datasetId: item.id, revision: item.revision, count: item.caseCount, state: 'ready' as const })),
    ...datasetCatalog.filter(item => !assets.datasets.some(dataset => dataset.id === item.datasetId))
      .map(item => ({ ...item, revision: undefined, count: item.caseCount })),
  ].filter(item => item.name.toLocaleLowerCase().includes(datasetQuery.trim().toLocaleLowerCase()));
  function useCatalogDataset(item: typeof datasetRows[number]) {
    if (item.datasetId) { chooseDataset(item.datasetId); return; }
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
  const noDataset = t('evaluation.experimentForm.noDataset');
  const viewDataset = t('evaluation.experimentDataset.view');
  const datasetFields = <>
    <div className="relative" onKeyDown={event => { if (event.key === 'Escape') setDatasetMenuOpen(false); }}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setDatasetMenuOpen(false); }}>
      <span id={modelOptionsId + '-dataset-label'} style={wizardLabel}>{t('evaluation.experimentForm.optionalDataset')}</span>
      <button style={{ ...wizardField, textAlign: 'left' }} type="button" aria-expanded={datasetMenuOpen}
        aria-labelledby={modelOptionsId + '-dataset-label ' + modelOptionsId + '-dataset-name'}
        onClick={() => { setDatasetQuery(''); setDatasetMenuOpen(value => !value); }}>
        <span id={modelOptionsId + '-dataset-name'}>{pendingImport?.name ?? dataset?.name ?? selectedDataset?.name ?? (datasetId || noDataset)}</span>
        <span className="float-right" aria-hidden="true">⌄</span>
      </button>
      {datasetMenuOpen && <div className="absolute z-30 mt-1 w-full rounded-xl border border-border bg-background p-2 shadow-lg">
        <Input autoFocus value={datasetQuery} aria-label={t('evaluation.experimentDataset.search')} placeholder={t('evaluation.experimentDataset.search')}
          onChange={event => setDatasetQuery(event.target.value)} />
        <ul className="mt-1 max-h-72 overflow-y-auto">
          {!datasetQuery && <li><button type="button" className="w-full rounded p-2 text-left text-sm hover:bg-background-secondary"
            onClick={() => chooseDataset('')}>{noDataset}</button></li>}
          {datasetRows.map(item => <li key={item.id + (item.datasetId ? '-ready' : '-catalog')} className="flex items-center gap-2 rounded px-2 hover:bg-background-secondary">
            <button type="button" className="flex flex-1 justify-between gap-4 py-2 text-left text-sm" disabled={item.state === 'unavailable'}
              onClick={() => useCatalogDataset(item)}>
              <span>{item.name}</span>
              <span className="shrink-0 text-foreground-muted">
                {item.count !== undefined && t('evaluation.experimentDataset.caseCount', { count: item.count })}{' '}
                {t('evaluation.experimentDataset.state.' + item.state)}
              </span>
            </button>
            {item.datasetId && <Link href={datasetDetailHref(item.datasetId, {
              revision: item.datasetId === datasetId ? revision ?? dataset?.revision : item.revision, fromExperiment: true,
            })} target="_blank" rel="noopener"
              className="shrink-0 text-xs text-primary hover:underline">{viewDataset}</Link>}
          </li>)}
        </ul>
        {datasetQuery && !datasetRows.length && <p className="p-2 text-sm text-foreground-muted">{t('evaluation.experimentDataset.noMatch')}</p>}
      </div>}
    </div>
    {pendingImport && <p role="status" className="text-sm text-foreground-muted">
      {t(datasetStatus === 'retrying' ? 'evaluation.experimentDataset.state.retrying' : 'evaluation.experimentDataset.state.importing')}
    </p>}
    {!!datasetId && <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {importedId === datasetId && <span role="status" className="text-success">{t('evaluation.experimentDataset.imported')}</span>}
      <Link href={datasetDetailHref(datasetId, { revision: revision ?? dataset?.revision, fromExperiment: true })} target="_blank" rel="noopener" className="text-primary hover:underline">{viewDataset}</Link>
    </div>}
    {!assets.datasets.length && !datasetCatalog.length && <Link href="/dataset/new" className="text-sm text-primary hover:underline">{t('evaluation.experimentForm.createDataset')}</Link>}
    {assets.nextDatasetCursor && <Button type="button" variant="outline" size="sm" disabled={loadingDatasets}
      onClick={() => void loadMoreDatasets()}>{t('evaluation.experimentForm.loadMoreDatasets')}</Button>}
    {datasetError && <p role="alert" className="break-words text-sm text-error">{evaluationPublicText(datasetError)}</p>}
  </>;
  const sourceSummary = mode === 'watch' ? t('evaluation.experimentAutomatic.watchInitialCount', { count: mappings.size })
    : mode === 'comparison' ? modelA.trim() + ' / ' + modelB.trim()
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
  const benchmarkName = dataset?.benchmark?.displayName || selectedDataset?.name;
  const summaries = [
    [experimentNameText, dataset?.name].filter(Boolean).join(' · '),
    isBenchmark ? sourceSummary : t(modeLabels[mode]),
    isBenchmark
      ? reliabilityPreviewSlots
        ? t('evaluation.reliability.plannedRunsSummary', {
          tasks: selectedExecutionCaseIds.size,
          total: selectedExecutionCaseIds.size * reliabilityPreviewSlots.length,
        })
        : benchmarkName ? t('evaluation.benchmarkExperimentForm.referenceSummary', { name: evaluationPublicText(benchmarkName) })
          : t('evaluation.benchmarkExperimentForm.hiddenReference')
      : t('evaluation.experimentParity.coverage', { references: step4Context.referenceCount, catalogs: step4Context.catalogCount, total: step4Context.caseCount }),
    t('evaluation.experimentParity.selectedEvaluators', { count: isBenchmark ? (reliabilityMode ? 0 : refs.length) + 1 : selectedRefs.length }),
  ];
  const displayedEvaluators = isBenchmark
    ? (benchmarkExperiment.supportsAdditional || reliabilityMode) ? benchmarkExperiment.evaluatorOptions : []
    : step4Evaluators;
  return <form className="experiment-form" onSubmit={submit} noValidate>
    <ExperimentStepper currentStep={step} availableThrough={isBenchmark ? Math.min(visited, step) : visited}
      summaries={summaries} benchmark={isBenchmark} disabled={saving || benchmarkExperiment.checking} onNavigate={next => {
        if (next > 1 && designIssue) { setStep(1); setError(t(designIssue)); return; }
        setStep(next);
        setError('');
        benchmarkExperiment.setError('');
      }} />
    <fieldset disabled={saving} className="min-w-0 rounded-xl border border-border bg-card px-[15px] py-[13px]">
      {step === 1 && <section className="space-y-4">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 14, marginBottom: 16 }}>
          <label className="block">
            <span style={wizardLabel}>{t('evaluation.experimentForm.experimentName')}</span>
            <input name="name" style={wizardField} required maxLength={100} value={experimentNameText}
              placeholder={t('evaluation.experimentParity.namePlaceholder')} onChange={event => setName(event.target.value)} />
          </label>
          <div>
            <label className="block">
              <span style={wizardLabel}>{t('evaluation.experimentForm.requiredAgent')}</span>
              <select style={wizardField} value={activeAgent?.id ?? (showSavedAgent ? agentName : '')} required onChange={event => {
                const chosen = agentChoices.find(item => item.id === event.target.value);
                resetTeam();
                setAgentName(chosen?.name ?? '');
                setAgentHarness(chosen?.harness);
                setVisited(1);
                setError('');
                benchmarkExperiment.setError('');
                setModelA('');
                setModelB('');
                clearTraceSelections();
                setTarget('');
                setAdvancedTarget(undefined);
              }}>
                <option value="">{t('evaluation.experimentForm.chooseAgent')}</option>
                {showSavedAgent && !activeAgent && <option value={agentName}>{evaluationPublicText(agentName)}</option>}
                {agentChoices.map(agent => <option key={agent.id} value={agent.id} disabled={agent.disabled}>
                  {evaluationPublicText(labelForAgent(agent))}{!isBenchmark && agent.traces !== undefined &&
                    ' · ' + t('evaluation.experimentForm.traceCount', { count: agent.traces })}{' · '}{agent.status === 'executable'
                    ? t('evaluation.experimentParity.agentTargets', { count: agent.count })
                    : t('evaluation.experimentForm.agentState.' + agent.status)}
                </option>)}
              </select>
            </label>
            <p className="mt-1 text-[10px] text-foreground-muted" aria-live="polite">
              {isBenchmark && benchmarkExperiment.targetError ? evaluationPublicText(benchmarkExperiment.targetError)
                : isBenchmark && !benchmarkExperiment.targets ? t('evaluation.benchmarkExperimentForm.loadingExecutionTargets')
                  : legacyHarborAgent ? t('evaluation.experimentForm.chooseNamedOpenCodeAgent')
                  : activeAgent?.disabled ? t('evaluation.experimentForm.agentUnavailableForDataset')
                    : t('evaluation.experimentParity.agentHelp')}
            </p>
            {!agents && <p role="status" className="text-xs text-foreground-muted">{t('evaluation.experimentParity.loadingAgents')}</p>}
            {agents && agentChoices.length === 0 && !agentErrors.length &&
              <p className="text-xs text-foreground-muted">{t('evaluation.experimentParity.noAgentCandidates')}</p>}
            {agentErrors.map((message, index) => <p key={index} role="alert" className="break-words text-xs text-error">{message}</p>)}
          </div>
        </div>
        {mode !== 'watch' && <div className="space-y-2">{datasetFields}</div>}
        <div>
          <span style={wizardLabel}>{t('evaluation.experimentParity.experimentType')}</span>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline"
              className={mode !== 'comparison' && !reliabilityMode ? 'border-primary-border bg-primary-subtle text-primary' : 'bg-background-secondary text-foreground-muted'}
              aria-pressed={mode !== 'comparison' && !reliabilityMode} onClick={() => {
                if (reliabilityMode) {
                  benchmarkExperiment.resetPreparation();
                  setReliabilityMode(false);
                  setVisited(1);
                }
                if (mode === 'comparison') changeMode(datasetId ? 'execute_then_score' : 'score_only');
              }}>
              {t('evaluation.experimentParity.singleGroup')}
            </Button>
            <Button type="button" size="sm" variant="outline"
              className={mode === 'comparison' ? 'border-group-a-border bg-group-a-subtle text-group-a' : 'bg-background-secondary text-foreground-muted'}
              aria-pressed={mode === 'comparison'} disabled={isBenchmark} onClick={() => {
                if (reliabilityMode) setReliabilityMode(false);
                changeMode('comparison');
              }}>
              {t('evaluation.experimentAutomatic.comparison')}
            </Button>
            <Button type="button" size="sm" variant="outline"
              className={reliabilityMode ? 'border-primary-border bg-primary-subtle text-primary' : 'bg-background-secondary text-foreground-muted'}
              aria-pressed={reliabilityMode}
              disabled={!reliabilityAvailable}
              title={reliabilityAvailable ? undefined : t('evaluation.reliability.onlyHarborTooltip')}
              onClick={() => {
                if (!reliabilityAvailable) return;
                benchmarkExperiment.resetPreparation();
                setReliabilityMode(true);
                setVisited(1);
                setError('');
                if (normalMode === 'comparison') setMode('execute_then_score');
              }}>
              {t('evaluation.reliability.experimentType')}
            </Button>
          </div>
          {reliabilityMode && (
            <ReliabilityClassPicker
              catalog={reliabilityCatalog ?? null}
              error={reliabilityCatalogError}
              selected={reliabilityClasses}
              onChange={next => {
                benchmarkExperiment.resetPreparation();
                setReliabilityClasses(next);
              }}
              selectedSubtypes={reliabilitySubtypes}
              onSubtypesChange={(key, next) => {
                benchmarkExperiment.resetPreparation();
                setReliabilitySubtypes(previous => ({ ...previous, [key]: next }));
              }}
            />
          )}
        </div>
        {mode === 'comparison' && <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm">
              {t('evaluation.experimentAutomatic.modelA')}
              <Input list={modelOptionsId} value={modelA} maxLength={256} onChange={event => setModelA(event.target.value)} />
            </label>
            <label className="block space-y-1 text-sm">
              {t('evaluation.experimentAutomatic.modelB')}
              <Input list={modelOptionsId} value={modelB} maxLength={256} onChange={event => setModelB(event.target.value)} />
            </label>
          </div>
          <datalist id={modelOptionsId}>{observedModels.map(model => <option key={model} value={model} />)}</datalist>
        </>}
      </section>}
      {step === 2 && <section className="space-y-3">
        {mode === 'comparison' ? <div className="rounded-lg border border-border bg-background-secondary p-3 text-sm">
          <h2 className="mb-1 font-semibold">{t('evaluation.experimentTraceSource.automaticPairing')}</h2>
          <p className="text-xs leading-relaxed text-foreground-secondary">{t('evaluation.experimentTraceSource.pairingHelp', {
            agent: agentLabel || '—', modelA: modelA.trim() || '—', modelB: modelB.trim() || '—',
          })}</p>
        </div> : <>
          <h2 className="text-sm font-semibold">{t('evaluation.experimentTraceSource.title')}</h2>
          <p className="text-xs text-foreground-muted">{t(mode === 'execute_then_score'
            ? 'evaluation.experimentTraceSource.generateHelp' : 'evaluation.experimentTraceSource.chooseHelp')}</p>
          <div role="group" aria-label={t('evaluation.experimentTraceSource.title')} className="inline-flex flex-wrap gap-1 rounded-lg border border-border p-1">
            <Button type="button" size="sm" aria-pressed={manualTraceSelection} variant={manualTraceSelection ? 'default' : 'ghost'}
              disabled={isBenchmark} onClick={() => { if (!manualTraceSelection) changeMode('score_only'); }}>{t('evaluation.experimentTraceSource.choose')}</Button>
            <Button type="button" size="sm" aria-pressed={mode === 'execute_then_score'} variant={mode === 'execute_then_score' ? 'default' : 'ghost'}
              disabled={!dataset || selectingTraces > 0} title={!dataset ? t('evaluation.experimentTraceSource.requiresDataset') : undefined}
              onClick={() => changeMode('execute_then_score')}>{t('evaluation.experimentTraceSource.generate')}</Button>
          </div>
          {runModes && <div className="inline-flex flex-wrap items-center gap-3 sm:ml-4">
            <span className="text-xs text-foreground-muted">{t('team.mode')}</span>
            <select aria-label={t('team.mode')} className="rounded-lg border border-primary-border bg-card px-3 py-2 text-sm text-primary"
              value={teamActive ? 'team' : 'single'} onChange={event => {
                if (event.target.value === 'team' && runModes === 'team') setTeamMode(true);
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
            <p role="status" className="text-xs">{teamSummary}</p>
            {capacityShort && <p className="text-xs text-error" role="alert">{t('team.capacityShort')}</p>}
            {selectedTeam?.roles && <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-foreground-muted">{t('team.planned')}</span>
              {selectedTeam.roles.map(role => <span key={role.id} className="break-all rounded-md border border-border bg-card px-2 py-1">
                {role.id}{role.skills.length ? ' → ' + role.skills.join(' · ') : ''}
              </span>)}
            </div>}
            <p className="text-xs text-foreground-secondary" role="status">{t(teamAssetHint(agentName, teamDevice, teamOptions.length, Boolean(deviceAgentError), !deviceAgents))}</p>
          </div>}
          {manualTraceSelection && <label className={'flex items-start gap-2.5 rounded-lg border p-3 text-xs ' +
            (mode === 'watch' ? 'border-primary bg-primary-subtle' : 'border-border bg-card')}>
            <input type="checkbox" className="mt-0.5 shrink-0 accent-primary" checked={mode === 'watch'} disabled={!agentName}
              onChange={event => changeMode(event.target.checked ? 'watch' : 'score_only')} />
            <span>
              <span className="mr-2 font-semibold">{t('evaluation.experimentTraceSource.watch')}</span>
              <span className="text-foreground-secondary">{t(agentName
                ? 'evaluation.experimentAutomatic.watchHelp' : 'evaluation.experimentTraceSource.watchNeedsAgent')}</span>
              {agentName && dataset && <span className="ml-1 text-foreground-secondary">
                {t('evaluation.experimentTraceSource.watchRemovesDataset')}
              </span>}
            </span>
          </label>}
        </>}
        {mode === 'execute_then_score' && !isBenchmark && !serverTargets.length && activeAgent?.count === 0 && <p className="text-xs text-foreground-muted">{t('evaluation.experimentForm.noExecutionTargetsAreConfiguredFor')}</p>}
        {mode === 'execute_then_score' && (isBenchmark ? benchmarkExperiment.executionFields : <>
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
            }} concurrency={concurrency} onConcurrency={setConcurrency} timeout={timeout} onTimeout={setTimeoutInput} />
          {deviceAgentError && <p role="alert" className="text-xs text-error">{deviceAgentError}</p>}
          {diagnostics.map((info, index) => <p key={index} className="text-xs text-foreground-muted">{info}</p>)}
          {advancedTarget && <div className="space-y-2">
            {availableVersions?.error && <p role="alert" className="text-sm text-error">{availableVersions.error}</p>}
            {availableVersions?.versions ? <>
              <label className="block space-y-1 text-sm">{t('evaluation.agentVersions.version')}
                <select className={selectStyle} value={selectedAgentVersion?.revision ?? ''} onChange={event => {
                  const reference = availableVersions.versions?.find(item => item.revision === event.target.value);
                  setVersionChoice({ scope: versionScope, reference: reference ?? null });
                }}>
                  <option value="">{t('evaluation.agentVersions.unrecorded')}</option>
                  {selectedAgentVersion && !availableVersions.versions.some(item => item.revision === selectedAgentVersion.revision) &&
                    <option value={selectedAgentVersion.revision}>v{selectedAgentVersion.revision}</option>}
                  {availableVersions.versions.map((item, index) => <option value={item.revision} key={item.revision}>
                    {index === 0 ? t('evaluation.agentVersions.latest', { version: item.revision }) : 'v' + item.revision}
                    {item.externalVersion ? ' · ' + item.externalVersion : ''}
                  </option>)}
                </select>
              </label>
              <p className="text-xs text-foreground-muted">{t('evaluation.agentVersions.experimentHelp')}</p>
            </> : !availableVersions?.error && <p role="status" className="text-xs text-foreground-muted">{t('common.loading')}</p>}
          </div>}
        </>)}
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
        {isBenchmark && benchmarkExperiment.preparationStatus}
        {manualTraceSelection && (mode !== 'watch' || agentName) && <ExperimentTraceSelection allowSubagents
          projectId={projectId} agentName={agentName} agentHarness={selectedHarness} traceAgentName={traceAgentName} watch={mode === 'watch'} filters={traceFilters} onFiltersChange={setTraceFilters}
          selectedInputs={selectedTraceInputs} selectedIds={new Set(mappings.keys())} pending={traceSelections.current}
          pendingCount={selectingTraces} onToggle={selectTrace} onClear={clearTraceSelections}
          renderBindings={dataset ? traces => <TraceCaseBindings key={datasetKey} projectId={projectId}
            cases={dataset.cases} traces={traces} mappings={mappings} onChange={(id, value) => setMappings(previous => {
              const next = new Map(previous);
              if (value) next.set(id, value); else next.delete(id);
              return next;
            })} /> : undefined} />}
      </section>}
      {step === 3 && (manualTraceSelection
        ? <TraceExpectedAnswers projectId={projectId} name={experimentNameText} agentName={agentName} dataset={dataset}
          cases={referenceCases} datasets={assets.datasets} nextDatasetPage={assets.nextDatasetCursor}
          loadingDatasets={loadingDatasets} onLoadDatasets={() => void loadMoreDatasets()} mappings={mappings}
          onApply={updates => setMappings(previous => new Map([...previous, ...updates]))} />
        : mode === 'comparison' && !dataset
          ? <section className="space-y-3">
            <h2 className="text-sm font-semibold">{t('evaluation.experimentWizard.expectedAnswers')}</h2>
            <p className="text-sm text-foreground-muted">{t('evaluation.experimentAnswers.comparisonNoDataset')}</p>
          </section>
          : <DatasetExpectedAnswers cases={referenceCases} dataset={dataset} comparison={mode === 'comparison'} faultModes={faultModes} reliabilitySlots={reliabilityPreviewSlots} />)}
      {step === 4 && <ExperimentEvaluatorPicker evaluators={displayedEvaluators} selected={isBenchmark ? (reliabilityMode ? [] : refs) : selectedRefs} onChange={setRefs}
        official={isBenchmark ? benchmarkExperiment.official : undefined}
        names={isBenchmark ? new Map(benchmarkExperiment.customOptions?.map(item => [item.key, evaluationPublicText(item.name)])) : undefined}
        reliabilityLocked={reliabilityMode}
        context={isBenchmark ? undefined : step4Context} summary={[
          [t('evaluation.experimentForm.experimentName'), experimentNameText || '—'],
          [t('evaluation.experimentList.agent'), evaluationPublicText(agentLabel || '—')],
          [t('evaluation.experimentForm.datasetVersion'), dataset ? dataset.name + ' · v' + dataset.revision : '—'],
          [t('evaluation.experimentWizard.traceSource'), sourceSummary],
          ...(runModes ? [[t('team.mode'), t(teamActive ? 'team.cluster' : 'team.single')] as [string, string]] : []),
          ...(teamActive && selectedTeam ? [[t(teamKind === 'swarm_skill' ? 'team.skill' : 'team.group'),
            selectedTeam.name + ' · ' + (selectedTeam.version || t('team.unknown'))] as [string, string]] : []),
          [t('evaluation.experimentWizard.expectedAnswers'), isBenchmark ? t('evaluation.benchmarkExperimentForm.hiddenReference')
            : mode === 'comparison' && !dataset ? t('evaluation.experimentAutomatic.noReference')
              : step4Context.referenceCount + ' / ' + step4Context.caseCount],
          ...(reliabilityMode ? [[
            t('evaluation.reliability.perturbationTypes'),
            reliabilityClasses.map(key => reliabilityClassLabel(key, t)).join(t('evaluation.shared.listSeparator')) +
              (selectedReliabilityConditions.length
                ? ` (${selectedReliabilityConditions.map(name => reliabilityConditionLabel(name, undefined, t)).join(t('evaluation.shared.listSeparator'))})`
                : ''),
          ] as [string, string]] : []),
          ...(isBenchmark ? [
            [t('evaluation.experimentParity.hostAndModel'), evaluationPublicText([benchmarkExperiment.target?.hostname ||
              benchmarkExperiment.target?.name, benchmarkExperiment.model].filter(Boolean).join(' / ') || '—')] as [string, string],
            [t('evaluation.benchmarkExperimentForm.concurrency'), String(benchmarkExperiment.concurrency)] as [string, string],
            [benchmarkExperiment.timeoutLabel, benchmarkExperiment.timeoutDisplay] as [string, string],
          ] : []),
          ...(!isBenchmark && mode === 'execute_then_score' ? [[t('evaluation.benchmarkExperimentForm.concurrency'), String(concurrency)] as [string, string],
            [t('evaluation.benchmarkExperimentForm.agentTimeoutSeconds'), timeout] as [string, string],
            [t('evaluation.experimentForm.executionTarget'), advancedTarget?.targetKey ?? (target || '—')] as [string, string]] : []),
          ...(mode === 'execute_then_score' && advancedTarget ? [[t('evaluation.experimentParity.hostAndModel'),
            t('evaluation.experimentParity.hostModelValue', {
              host: selectedDevice?.hostname || selectedDevice?.host || advancedTarget.selection.clientId,
              platform: advancedTarget.selection.platform,
              model: advancedTarget.selection.model || t('evaluation.experimentAdvancedTarget.deviceDefault'),
            })] as [string, string]] : []),
          ...(mode === 'execute_then_score' && selectedAgentVersion ? [[t('evaluation.agentVersions.version'),
            'v' + selectedAgentVersion.revision] as [string, string]] : []),
        ]} />}
      {step === 4 && !isBenchmark && mode !== 'watch' && <ExperimentEvaluatorSettings selected={selectedRefs}
        evaluators={step4Evaluators} value={evaluatorSettings} onChange={setEvaluatorSettings} uniform={uniform} onUniform={setUniform} />}
      {step === 4 && teamBlocked && <p role="alert" className="text-xs text-error">{t(capacityShort ? 'team.capacityShort' : chooseTeam)}</p>}
      {step === 4 && missingChecks && <p role="alert" className="text-xs text-error">{t('team.missingChecks')}</p>}
      {step === 4 && !isBenchmark && invalidSettings && <p role="alert" className="text-xs text-error">
        {t('evaluation.evaluatorRunSettings.invalid')}
      </p>}
      {step === 4 && isBenchmark && benchmarkExperiment.supportsAdditional && !benchmarkExperiment.customOptions &&
        <p role="status" className="text-xs text-foreground-muted">{t('evaluation.benchmarkExperimentForm.loadingCustomEvaluators')}</p>}
      {step === 4 && isBenchmark && benchmarkExperiment.customError &&
        <p role="alert" className="text-sm text-error">{evaluationPublicText(benchmarkExperiment.customError)}</p>}
      {localizedError && <p role="alert" className="mt-3 break-words text-sm text-error">{localizedError}</p>}
      {checkingGrading && <p role="status" className="mt-3 text-sm text-foreground-muted">{t('evaluation.verifier.preparing')}</p>}
      {savedId && localizedError && <Link className="text-sm text-primary hover:underline" href={`/experiments/${encodeURIComponent(savedId)}`}>{t('evaluation.experimentList.openDraft')}</Link>}
      <div className="mt-3.5 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
        {step > 1 && <Button type="button" size="sm" variant="ghost"
          className="h-[30px] rounded-lg px-3.5 text-xs font-semibold text-foreground-secondary" disabled={benchmarkExperiment.checking}
          onClick={() => { setError(''); benchmarkExperiment.setError(''); setStep(value => value - 1); }}>
          ← {t('evaluation.experimentWizard.previous')}
        </Button>}
        {step < 4 ? <Button key="advance" type="button" size="sm"
          className="h-[30px] rounded-lg px-3.5 text-xs font-semibold shadow-none" onClick={event => {
          event.preventDefault();
          nextStep();
        }} disabled={selectingTraces > 0 ||
          (step === 1 && Boolean(pendingImport || designIssue || (mode === 'comparison' && automatic?.error))) ||
          (step === 2 && mode === 'execute_then_score' && (isBenchmark
            ? benchmarkExperiment.checking || !benchmarkExperiment.validExecution : teamBlocked || selectedExecutionCaseIds.size === 0))}>
          {step === 2 && benchmarkExperiment.checking ? t('evaluation.benchmarkExperimentForm.checkingEnvironment')
            : t('evaluation.experimentWizard.advance', {
              step: t('evaluation.experimentWizard.' + (step === 1 && isBenchmark ? 'configureAnswer' : experimentSteps[step])),
            }) + ' →'}
        </Button> : <Button key="submit" type="submit" size="sm"
          className="h-[30px] rounded-lg px-3.5 text-xs font-semibold shadow-none" disabled={saving || selectingTraces > 0 ||
          (isBenchmark ? !benchmarkExperiment.validExecution : (mode === 'execute_then_score' && !dataset) || teamBlocked || missingChecks || Boolean(step4Issue) || invalidSettings || !selectedRefs.length)}>
          {saving ? t('evaluation.experimentForm.creating') : t('evaluation.experimentWizard.startExperiment')}
        </Button>}
      </div>
    </fieldset>
  </form>;
}

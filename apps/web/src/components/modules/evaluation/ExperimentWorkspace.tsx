'use client';

import { requestUuid } from '@/lib/shared/client/request-uuid';
import { ExperimentReportAnalytics } from './ExperimentReportAnalytics';
import { PendingExperimentCancellations } from './PendingExperimentCancellations';
import { comparisonHref } from './useExperimentComparison';
import { ExperimentList } from './ExperimentList';
import { BenchmarkResultView } from './BenchmarkResultView';
import { BenchmarkExperimentCaseDetail } from './HarborExperimentCaseDetail';
import { HarborExperimentReport } from './HarborExperimentReport';
import Link from 'next/link';
import { ExperimentBackButton } from './ExperimentReportPresentation';
import { ExperimentRenameButton } from './ExperimentRenameButton';
import { ExperimentCaseDetail } from './ExperimentCaseDetail';
import { evaluatorLabels } from './EvaluatorCatalog';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { createEvaluationClient } from '@/lib/api/modules/evaluation/evaluation';
import type { Experiment, ExperimentReport } from '@/lib/api/modules/evaluation/evaluation';
import { ApiRequestError, errorMessage, localizedServiceError } from '@/lib/shared/errors/api-request';
import { useTriggerModelLabel } from './useExperimentSkill';
import { ExperimentForm } from './ExperimentForm';
import { ExperimentComments } from './ExperimentManagement';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import type { ExperimentCasePage } from '@/lib/modules/evaluation/experiment-case-page';
import { experimentSkillLabel } from '@/lib/modules/evaluation/experiment-comparison';
import { isNativeWorkbenchExperiment, type WorkbenchExperiment } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { experimentScoreValues } from '@/lib/modules/evaluation/experiment-score';
import { benchmarkAgentDisplayName, isEnterpriseExperimentTarget } from '@/lib/modules/evaluation/experiment-agent-choices';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { useExperimentAgentCatalog } from './useExperimentAgentCatalog';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useSameConfigExperiment } from './useSameConfigExperiment';

const api = createEvaluationClient();
const stateLabel = (t: Translate): Record<Experiment['state'], string> => ({
  draft: t('evaluation.experimentWorkspace.draft'),
  queued: t('evaluation.experimentWorkspace.queued'),
  running: t('evaluation.experimentWorkspace.running'),
  completed: t('evaluation.experimentWorkspace.completed'),
  failed: t('evaluation.experimentWorkspace.failed'),
  cancelled: t('evaluation.experimentWorkspace.canceled'),
});
const stateBadge: Record<Experiment['state'], string> = {
  draft: 'ai-badge-gr', queued: 'ai-badge-y', running: 'ai-badge-y', completed: 'ai-badge-g',
  failed: 'ai-badge-r', cancelled: 'ai-badge-gr',
};

function active(state: Experiment['state']) {
  return state === 'queued' || state === 'running';
}

export function ExperimentDetail({ projectId, id, initialCasePage, embedded }: {
  projectId: string; id: string; initialCasePage?: ExperimentCasePage;
  embedded?: Pick<WorkbenchExperiment, 'preset' | 'traceSource'> & {
    onBack: () => void; label: string; executionDetails?: ReactNode; skillComparison?: boolean;
  };
}) {
  const { t, localeTag } = useI18n();
  const [report, setReport] = useState<ExperimentReport>();
  const [readError, setReadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [caseId, setCaseId] = useState<string>();
  const embeddedReport = useRef<HTMLElement>(null);
  const caseRegion = useRef<HTMLDivElement>(null);
  const reportPosition = useRef<{ top: number; trigger: HTMLElement | null }>(undefined);
  const inWorkbench = Boolean(embedded);
  const refreshReport = useCallback(() => setRefresh(value => value + 1), []);
  const startKey = useRef<string>(undefined);
  const pending = useRef<AbortController>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!inWorkbench) return;
    const workspace = embeddedReport.current?.closest<HTMLElement>('section.overflow-auto');
    if (caseId) {
      if (workspace) workspace.scrollTop = 0;
      caseRegion.current?.focus({ preventScroll: true });
    } else if (reportPosition.current) {
      if (workspace) workspace.scrollTop = reportPosition.current.top;
      reportPosition.current.trigger?.focus({ preventScroll: true });
      reportPosition.current = undefined;
    }
  }, [caseId, inWorkbench]);

  function openCase(next: string) {
    reportPosition.current = {
      top: embeddedReport.current?.closest<HTMLElement>('section.overflow-auto')?.scrollTop ?? 0,
      trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    };
    setCaseId(next);
  }

  function closeCase() {
    setCaseId(undefined);
    refreshReport();
  }

  useEffect(() => {
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polling = false;
    async function load() {
      try {
        const data = await api.getExperimentReport(projectId, id, request.signal);
        if (request.signal.aborted) return;
        setReadError('');
        setReport(data);
        const running = Boolean(data.cancellationPending || data.job && (active(data.job.state) || Object.values(data.job.caseRetries ?? {}).some(retry => active(retry.state))));
        polling = running || Boolean(data.traceLinksPending);
        if (polling) timer = setTimeout(() => void load(), running ? 1000 : 5000);
      } catch (failure) {
        if (request.signal.aborted) return;
        setReadError(errorMessage(failure));
        if (polling && (!(failure instanceof ApiRequestError) || failure.details.retryable)) {
          timer = setTimeout(() => void load(), 3000);
        }
      }
    }
    void load();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [projectId, id, refresh]);

  async function submit(action: 'start' | 'cancel') {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setActionError('');
    setSubmitting(true);
    try {
      if (action === 'start') {
        startKey.current ??= requestUuid();
        await api.startExperiment(projectId, id, startKey.current, request.signal);
      } else {
        const result = await api.cancelExperiment(projectId, id, request.signal);
        if (!request.signal.aborted) setReport(result);
      }
    } catch (failure) {
      if (!request.signal.aborted) setActionError(errorMessage(failure));
    } finally {
      pending.current = undefined;
      if (!request.signal.aborted) {
        setRefresh(previous => previous + 1);
        setSubmitting(false);
      }
    }
  }

  const back = <ExperimentBackButton onBack={embedded?.onBack} />;
  const refreshButton = <Button variant="outline" size="sm" onClick={() => setRefresh(previous => previous + 1)}>{t('evaluation.experimentWorkspace.refresh')}</Button>;
  const experiment = report?.experiment;
  const modelLabel = useTriggerModelLabel(projectId, experiment?.skill?.preset === 'trigger');
  const benchmarkPlan = experiment?.plan.mode === 'benchmark' ? experiment.plan : undefined;
  const devicePlan = experiment?.plan.mode === 'device_execute_then_score' ? experiment.plan : undefined;
  const harbor = benchmarkPlan?.adapterKey === 'harbor' ? benchmarkPlan : undefined;
  const onOpenCase = embedded ? openCase : undefined;
  const catalogTarget = benchmarkPlan ?? devicePlan?.deviceSelection;
  const agentCatalog = useExperimentAgentCatalog(projectId, !!catalogTarget && isEnterpriseExperimentTarget(catalogTarget));
  const title = experiment?.name ?? t('evaluation.experimentAnalytics.title');
  const copyOperation = useEvaluationMutation();
  const sameConfig = useSameConfigExperiment(projectId, id, copyOperation.run);
  const repeat = experiment && <Button type="button" size="sm" variant="outline" disabled={copyOperation.busy}
    title={sameConfig.title} onClick={() => sameConfig.start(Boolean(benchmarkPlan))}>
    {sameConfig.label ?? t('evaluation.experimentList.sameConfiguration')}
  </Button>;
  const rename = experiment && <ExperimentRenameButton experimentId={id} projectId={projectId} name={experiment.name} showLabel
      onRenamed={name => {
        setReport(previous => previous && ({ ...previous, experiment: { ...previous.experiment, name } }));
        setRefresh(value => value + 1);
      }} />;
  function layout(content: ReactNode) {
    if (!embedded) return <><WorkspaceTopBar title={title} actions={<>
      {experiment?.skill && experiment.optimization && <Button size="sm" variant="outline" asChild>
        <Link href={'/skill-opt/' + encodeURIComponent(experiment.skill.name) + '/' + experiment.skill.version +
          '?task=' + encodeURIComponent(experiment.optimization.taskId)}>{t('optimization.experiments.title')}</Link>
      </Button>}
      {experiment?.state === 'completed' && <Button size="sm" variant="outline" asChild>
        <Link href={comparisonHref([experiment.id])}>{t('evaluation.compare.action')}</Link>
      </Button>}{repeat}{rename}</>} />
      <PageContainer className="!pt-2">
        <div className="mb-3 flex items-center">{back}</div>
        {content}
      </PageContainer></>;
    return <section ref={embeddedReport} data-workbench-experiment-result className="min-w-0">
      <div hidden={Boolean(caseId)}>
        <header className="mb-4 flex flex-wrap items-start gap-3">
          {back}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><h2 className="break-words text-base font-semibold">{title}</h2>{rename}</div>
            <p className="text-sm text-foreground-muted">{embedded.label}</p>
          </div>
        </header>
        {content}
      </div>
      {caseId && experiment && <div ref={caseRegion} tabIndex={-1}>
        {harbor
          ? <BenchmarkExperimentCaseDetail key={caseId} projectId={projectId} id={id} caseId={caseId} onBack={closeCase} />
          : <ExperimentCaseDetail key={caseId} projectId={projectId} id={id} caseId={caseId}
            embeddedExperiment={experiment} onBack={closeCase} />}
      </div>}
    </section>;
  }
  if (!report || !experiment) return layout(readError
    ? <><p role="alert" className="mb-3 break-words text-sm text-error">{readError}</p>{refreshButton}</>
    : <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentWorkspace.loadingExperiments')}</p>);
  const { job, results } = report;
  const plan = experiment.plan;
  const state = job?.state ?? experiment.state;
  const scored = experimentScoreValues(results).length;
  const unscored = results.filter(result => result.status === 'unscored').length;
  const partial = plan.mode !== 'benchmark' && !inWorkbench ? experiment.listSummary?.partial ?? (state === 'failed' && scored > 0)
    : state === 'completed' && (experiment.listSummary?.partial ?? (scored > 0 && unscored > 0));
  const device = plan.mode === 'device_execute_then_score' ? plan.deviceSelection : undefined;
  const comparison = plan.mode === 'score_only' && plan.comparison;
  const executionTarget = harbor ?? device;
  const agentVersion = plan.mode === 'device_execute_then_score' ? plan.agentVersion : undefined;
  const labels = evaluatorLabels(t);
  const evaluatorNames = new Map(results.flatMap(result => typeof result.evidence?.evaluatorName === 'string'
    ? [[result.evaluator.key + '@' + result.evaluator.version, result.evidence.evaluatorName] as const] : []));
  const agent = plan.mode === 'benchmark' ? benchmarkAgentDisplayName(plan, agentCatalog, t('evaluation.experimentList.jiuwenEnterprise'))
    : plan.mode === 'device_execute_then_score'
    ? evaluationPublicText(benchmarkAgentDisplayName({ ...plan.deviceSelection, agentLabel: plan.agentLabel }, agentCatalog, t('evaluation.experimentList.jiuwenEnterprise')))
    : plan.mode === 'execute_then_score' ? plan.executionTarget
      : plan.watch ? ('allAgents' in plan.watch ? t('evaluation.flow.allAgents') : plan.watch.agentName)
      : plan.comparison?.agentName ?? plan.sourceAgent?.agentName;
  const count = plan.mode === 'benchmark' ? 1 + (plan.additionalEvaluators?.length ?? 0) : plan.evaluators.length;
  const caseCount = job?.totalCases ?? experiment.listSummary?.caseCount ??
    (plan.mode === 'score_only' ? plan.evidence.length : plan.caseIds?.length);
  const assetVersions = (datasetName?: string) => <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3 text-xs">
    <span className="text-foreground-muted">{t('evaluation.experimentWorkspace.selectedAssetVersions')}</span>
    {devicePlan?.collaboration && <span className="rounded bg-primary-subtle px-2 py-1 text-primary">
      {t('team.cluster')} · {t(devicePlan.collaboration.assetRef.kind === 'swarm_skill' ? 'team.skill' : 'team.group')} · {devicePlan.collaboration.assetRef.name} · {devicePlan.collaboration.assetRef.version || t('team.unknown')}
    </span>}
    {experiment.skill && <span className="ai-badge ai-badge-gr">{experimentSkillLabel(experiment, t('evaluation.flow.disabledSkill'))}</span>}
    {agentVersion && <span className="ai-badge ai-badge-gr">{t('evaluation.agentVersions.version')} · v{agentVersion.revision}</span>}
    {plan.dataset && <Link className="ai-badge ai-badge-gr" href={'/dataset/' + encodeURIComponent(plan.dataset.id) +
      '?revision=' + encodeURIComponent(plan.dataset.revision)}>
      {datasetName ?? t('evaluation.experimentWorkspace.datasets')} v{plan.dataset.revision} ↗
    </Link>}
    {(plan.mode === 'benchmark' ? plan.additionalEvaluators ?? [] : plan.evaluators).map(({ key, version }) => {
      if (key === 'preset-skill-trigger') return <span className="ai-badge ai-badge-gr" key={key}>
        {t('evaluation.flow.triggerMetric')} · v{version}</span>;
      const id = key + '@' + version;
      const custom = evaluatorNames.has(id) || key.startsWith('custom-');
      const query = new URLSearchParams({ version, ...(custom && { custom: '1' }) });
      return <Link key={id} className="ai-badge ai-badge-gr"
        href={'/metrics/evaluators/' + encodeURIComponent(key) + '?' + query}>
        {labels[key]?.name ?? evaluatorNames.get(id) ?? key} · {version.startsWith('v') ? version : 'v' + version} ↗
      </Link>;
    })}
  </div>;
  const configuration = (datasetName?: string) => <>
    {plan.dataset && <p className="text-foreground-muted">{t('evaluation.experimentWorkspace.datasets')} <Link className="text-primary hover:underline"
      href={`/dataset/${encodeURIComponent(plan.dataset.id)}?revision=${encodeURIComponent(plan.dataset.revision)}`}>
      {datasetName && datasetName + ' '}v{plan.dataset.revision}</Link></p>}
    {(plan.mode === 'execute_then_score' || plan.mode === 'device_execute_then_score') &&
      <p className="text-foreground-muted">{t('evaluation.experimentWorkspace.executionTarget', { executionTarget: plan.executionTarget })}</p>}
    {job && !harbor && <p className="break-words text-foreground-muted">{t('evaluation.experimentWorkspace.runId')} <span className="font-mono text-xs">{job.id}</span></p>}
  </>;
  const summary = (datasetName?: string) => <div className="space-y-2 rounded-[10px] border border-border bg-card px-4 py-2.5 text-xs">
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-2">
        <span role="status" className={'ai-badge !px-2 !text-[11px] ' + (partial || report.cancellationPending ? 'ai-badge-y' : stateBadge[state])}>
          {report.cancellationPending ? t('evaluation.harborReport.stopping') : partial ? t('evaluation.experimentList.partial') : stateLabel(t)[state]}
        </span>
        {experiment.skill?.preset === 'trigger' ? <span>
          <span className="text-foreground-muted">{t('evaluation.experimentWorkspace.reportModel')} </span>
          {modelLabel(experiment.skill.model)}
        </span> : agent && <span><span className="text-foreground-muted">{t('evaluation.experimentWorkspace.reportAgent')} </span>{agent}</span>}
        {executionTarget && <>
          <span><span className="text-foreground-muted">{t('evaluation.experimentWorkspace.reportModel')} </span>
            {executionTarget.model || t('evaluation.experimentWorkspace.deviceDefaultModel')}</span>
          <span className="wrap-anywhere"><span className="text-foreground-muted">{t('evaluation.experimentWorkspace.reportPlatform')} </span>
            {executionTarget.platform} · {executionTarget.clientId}</span>
        </>}
        {harbor && <>
          <span><span className="text-foreground-muted">{t('evaluation.harborReport.concurrency')} </span>{harbor.concurrency}</span>
          <span className="text-foreground-muted">{harbor.timeoutSeconds === undefined ? t('evaluation.harborReport.taskTimeouts')
            : t('evaluation.harborReport.runLimit', { seconds: harbor.timeoutSeconds })}</span>
        </>}
        {caseCount !== undefined && <span><span className="text-foreground-muted">{t('evaluation.experimentWorkspace.case')} </span>{caseCount}</span>}
        <span><span className="text-foreground-muted">{t('evaluation.experimentWorkspace.evaluators')} </span>{count}</span>
        <span className="text-foreground-muted">{t('evaluation.experimentWorkspace.createdOn', { time: new Date(experiment.createdAt).toLocaleString(localeTag, { hour12: false }) })}</span>
        {job && active(job.state) && <span>{t('evaluation.experimentWorkspace.caseProgress', { completed: job.completedCases, total: job.totalCases })}</span>}
        {unscored > 0 && state !== 'draft' && !active(state) && <>
          <span>{t('evaluation.experimentWorkspace.scoredResults', { count: scored })}</span>
          <span>{t('evaluation.experimentWorkspace.unscoredResults', { count: unscored })}</span>
        </>}
      </div>
      {(embedded || experiment.state === 'draft' || job && active(job.state)) && <div className="ml-auto flex shrink-0 flex-wrap gap-2">
        {embedded && refreshButton}
        {experiment.state === 'draft' && !embedded?.executionDetails && <Button size="sm" disabled={submitting} onClick={() => void submit('start')}>{t('evaluation.experimentWorkspace.startExperiment')}</Button>}
        {job && active(job.state) && <Button variant="outline" size="sm" disabled={submitting} onClick={() => void submit('cancel')}>{t('evaluation.experimentWorkspace.cancelRun')}</Button>}
      </div>}
    </div>
    {!embedded && (plan.dataset || count > 0) && assetVersions(datasetName)}
    {job?.errorId && <p role="alert" className="break-words text-error">{t('evaluation.experimentWorkspace.experimentFailedErrorId', {
      value1: localizedServiceError(job.errorCode ?? '', job.errorCode ?? 'EXPERIMENT_FAILED'), errorId: job.errorId,
    })}</p>}
  </div>;
  const isReliabilityExperiment = Boolean(harbor?.reliability);
  const supportsComments = plan.mode === 'benchmark'
    ? Boolean(harbor) && !isReliabilityExperiment
    : !isNativeWorkbenchExperiment(id);
  return layout(<>
      {!embedded && <PendingExperimentCancellations projectId={projectId} revision={refresh} />}
      {!embedded && sameConfig.notice && <p role="status" className="mb-3 text-sm text-foreground-muted">{sameConfig.notice}</p>}
      {!embedded && copyOperation.error && <p role="alert" className="mb-3 break-words text-sm text-error">{copyOperation.error}</p>}
      {readError && <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 break-words text-sm text-error">{readError}{refreshButton}</div>}
      {actionError && <p role="alert" className="mb-3 break-words text-sm text-error">{actionError}</p>}
      {embedded && plan.mode !== 'benchmark' && <div className="mb-3.5">{summary()}</div>}
      {experiment.plan.mode === 'benchmark'
        ? experiment.plan.adapterKey === 'harbor'
          ? <HarborExperimentReport key={experiment.id} projectId={projectId} id={experiment.id} revision={refresh}
            plan={experiment.plan} results={results} resultsReady={state === 'completed'} onOpenCase={onOpenCase}
            initialCasePage={initialCasePage} summary={summary} onChanged={refreshReport} />
          : <BenchmarkResultView key={experiment.id} projectId={projectId} experimentId={experiment.id} revision={refresh}
            plan={experiment.plan} results={results} summary={summary} />
        : <ExperimentReportAnalytics projectId={projectId} report={report} revision={refresh} initialCasePage={initialCasePage}
          onChanged={refreshReport} onOpenCase={onOpenCase}
          summary={embedded ? undefined : comparison && experiment.state !== 'draft' && !(job && active(job.state)) ? assetVersions() : summary()}
          workbench={embedded && {
            preset: embedded.preset, traceSource: embedded.traceSource, configuration: configuration(), skillComparison: embedded.skillComparison,
          }} />}
      {embedded?.executionDetails}
      {!embedded && !comparison && supportsComments &&
        <div className="mt-3.5 rounded-[10px] border border-border bg-card px-4 py-3.5">
          <ExperimentComments projectId={projectId} id={id} scope={{}} inline title={t('evaluation.harborReport.experimentComments')} />
        </div>}
  </>);
}

function NewExperiment({ projectId, initialDataset, initialSkill, reuseFrom }: {
  projectId: string;
  initialSkill?: {name:string;version:number};
  initialDataset?: { id: string; revision?: string };
  reuseFrom?: string;
}) {
  const { t } = useI18n();
  const [source, setSource] = useState<Experiment>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!reuseFrom) return;
    const request = new AbortController();
    api.getExperimentReport(projectId, reuseFrom, request.signal).then(({ experiment }) => {
      if (!request.signal.aborted) setSource(experiment);
    }).catch(failure => {
      if (!request.signal.aborted) setError(errorMessage(failure));
    });
    return () => request.abort();
  }, [projectId, reuseFrom]);

  return <>
    <WorkspaceTopBar title={<span className="flex items-center gap-4">
      <Link href="/experiments" className="text-xs font-medium text-foreground-secondary hover:text-primary">‹ {t('common.back')}</Link>
      {t('evaluation.experimentWorkspace.createExperiment')}</span>} />
    <PageContainer className="[&>*]:shrink-0">
      {source?.skill && (source.optimization || source.skill.draft) && <p className="mb-3 text-xs text-foreground-secondary">
        {t('evaluation.flow.draftCopy', { draft: experimentSkillLabel(source)!, version: source.skill.version })}
      </p>}
      {error ? <p role="alert" className="break-words text-sm text-error">{error}</p>
        : reuseFrom && !source ? <p role="status" className="text-sm text-foreground-muted">{t('evaluation.experimentForm.loadingExperimentConfiguration')}</p>
        : source?.plan.mode === 'score_only' && source.plan.comparison
          ? <p role="status" className="text-sm text-foreground-secondary">{t('evaluation.flow.pairedCopyUnavailable')}</p>
        : <ExperimentForm projectId={projectId} initialSkill={initialSkill} initialDataset={source?.plan.dataset ?? initialDataset} source={source} />}
    </PageContainer>
  </>;
}

export function ExperimentWorkspace(props: { projectId: string } & (
  { mode: 'list' } | { mode: 'new'; initialSkill?: {name:string;version:number}; initialDataset?: { id: string; revision?: string }; reuseFrom?: string } | { mode: 'detail'; id: string; initialCasePage?: ExperimentCasePage }
)) {
  if (props.mode === 'list') return <main className="flex min-h-0 min-w-0 flex-1 flex-col">
    <ExperimentList projectId={props.projectId} />
  </main>;

  return <main className="min-w-0 flex-1">
    {props.mode === 'new' && <NewExperiment key={props.reuseFrom ?? 'new'} projectId={props.projectId} initialDataset={props.initialDataset} initialSkill={props.initialSkill} reuseFrom={props.reuseFrom} />}
    {props.mode === 'detail' && <ExperimentDetail key={JSON.stringify([props.id, props.initialCasePage])} projectId={props.projectId} id={props.id} initialCasePage={props.initialCasePage} />}
  </main>;
}

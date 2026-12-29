'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { History, LoaderCircle, Plus } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Button } from '@/components/shared/ui/button';
import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/shared/ui/dialog';
import { Pagination } from '@/components/modules/diagnosis/pagination';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { ExperimentStepper } from '@/components/modules/evaluation/ExperimentStepper';
import { InsightReadState, useInsightRead } from '@/components/shared/feedback/InsightReadState';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { createSkillCandidateClient, type SkillCandidate, type SourceFinding, type VerificationSettings } from '@/lib/api/modules/optimization/skill-candidates';
import { DiagnosisOptimizationDraft } from '@/components/modules/diagnosis/DiagnosisOptimizationDraft';
import { createDiagnosisClient } from '@/lib/api/modules/diagnosis/diagnosis';
import { createCandidateRequestKey, createOptimizationClient, type TeamPlan } from '@/lib/api/modules/optimization/optimization';
import { createWorkbenchEvaluationApi, type WorkbenchExperimentCatalog } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { draftFiles, sourcePointRef, optimizationTargets, optimizationProgress, verificationDevices } from '@/lib/modules/optimization/experiment-optimization';
import { saveSkillZip } from '@/lib/modules/optimization/download-skill-zip';
import type { Translate } from '@/i18n/messages';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { statusLabels } from './SkillCandidateRecords';
import { CandidateDiffPreview } from './CandidateDiffPreview';
import { box, ExperimentFindings, field, link, muted, tag } from './ExperimentFindings';
import { PublishResult, SettingsSummary, StrategySummary, VerificationPlan, VerificationResults } from './ExperimentVerification';

const api = createOptimizationClient();
const diagnosis = createDiagnosisClient();

function RelatedTeamSkills({ projectId, runId }: { projectId: string; runId: string }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  const read = useInsightRead(useCallback(async (signal: AbortSignal) =>
    opened ? diagnosis.getRun(projectId, runId, signal) : undefined, [projectId, runId, opened]));
  return <details className={box} onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
    <summary className="cursor-pointer font-medium">{t('team.relatedSkills')}</summary>
    {opened && <InsightReadState state={read} loading={t('common.loading')} />}
    {read?.data && <DiagnosisOptimizationDraft projectId={projectId} run={read.data} />}
  </details>;
}
const library = createSkillLibraryClient();
const candidates = createSkillCandidateClient();
const evaluation = createWorkbenchEvaluationApi();
const k = 'optimization.experiments.';

function taskLabel(t: Translate, record: SkillCandidate) {
  if (record.verificationMode === 'manual' && record.status === 'pending_retest') return t(k + 'manualPending');
  if (record.canConfirmManually && record.status === 'retest_failed') return t(k + 'platformIncomplete');
  if (record.status === 'retest_passed') return t(k + 'platformVerified');
  if (record.status === 'published' && record.verificationMode) return t(k + record.verificationMode + 'Verified')
    + ' · ' + statusLabels(t).published;
  return statusLabels(t)[record.status];
}

function CandidateDraft({ record, edits, update, editable = false }: {
  record: SkillCandidate; edits: Record<string,string>; update(value:Record<string,string>): void; editable?: boolean;
}) {
  const { t } = useI18n();
  const [path, setPath] = useState('');
  const files = (record.diff ?? []).map(file => ({...file,after:editable ? edits[file.path] ?? file.after : file.after}));
  const editing = files.find(file => file.path === path);
  return <section className={box + ' space-y-4'}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{t(k + 'draft')} {record.candidateVersionLabel}</h2>
      <span className={tag}>{taskLabel(t, record)}</span>
    </div>
    <p className="text-foreground-secondary">{record.summary}</p>
    {editable && <div className="flex flex-wrap items-center gap-2">
      <p className={muted + ' mr-auto'}>{t(k + 'editHint')}</p>
      <ChoiceSelect value={path} label={t(k + 'edit')} className="max-w-72" onValueChange={setPath}>
        <option value="">{t(k + 'edit')}</option>
        {files.filter(file => file.after != null).map(file => <option key={file.path} value={file.path}>{file.path}</option>)}
      </ChoiceSelect>
    </div>}
    {editing && editable && <>
      <textarea value={editing.after ?? ''} className={field + ' min-h-56 w-full py-2 font-mono text-xs'}
        aria-label={editing.path} onChange={e => update({...edits, [editing.path]:e.target.value})} />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => { const reset = {...edits}; delete reset[path]; update(reset); }}>{t(k + 'reset')}</Button>
        <Button size="sm" onClick={() => setPath('')}>{t(k + 'checkDiff')}</Button>
      </div>
    </>}
    {files.length > 0 && <CandidateDiffPreview files={files} expanded />}
  </section>;
}

function OptimizationRecords({ records, open, close }: {
  records: SkillCandidate[]; open(record:SkillCandidate): void; close(): void;
}) {
  const { t, localeTag } = useI18n();
  const [page, setPage] = useState(1);
  return <Dialog open onOpenChange={show => { if (!show) close(); }}>
    <DialogContent className="max-w-3xl text-sm">
      <DialogTitle>{t(k + 'history',{ count:records.length })}</DialogTitle>
      <DialogDescription>{t(k + 'historyHint')}</DialogDescription>
      <div className="divide-y divide-border">
        {records.slice((page - 1)*6, page*6).map(row =>
          <button key={row.id} onClick={() => open(row)} className="flex w-full flex-wrap items-center justify-between gap-3 rounded-md p-3 text-left hover:bg-background-secondary">
            <span className="min-w-0 flex-1">
              <strong className="block" title={row.id}>#{row.id.slice(-8)} · {row.candidateVersionLabel}</strong>
              <span className="line-clamp-2 break-words">{row.summary}</span>
              {row.createdAt && <span className={muted}>{new Date(row.createdAt).toLocaleString(localeTag, { hour12:false })}</span>}
            </span>
            {!['published','manual_verified','retest_passed'].includes(row.status) &&
              <span className={tag}>{t(k + (row.verificationMode === 'manual' ? 'manualMode' : 'platformMode'))}</span>}
            {!!row.workflow!.rounds.length && <span className={tag}>{t(k + 'nRounds',{ count:row.workflow!.rounds.length })}</span>}
            <span className={link}>{taskLabel(t, row)} →</span>
          </button>)}
      </div>
      {records.length > 6 && <Pagination total={records.length} page={page} pageSize={6} onPageChange={setPage} />}
    </DialogContent>
  </Dialog>;
}

type OptimizationProps = {
  projectId: string; initialTask?: string; initialDiagnosis?: string; initialFinding?: number; initialPlan?: string;
};
type Target = ReturnType<typeof optimizationTargets>[number];

export function ExperimentOptimization({ name, version, ...props }: OptimizationProps & (
  { name: string; version: number } | { name?: never; version?: never }
)) {
  const { projectId } = props;
  const { t } = useI18n();
  const [revision, retry] = useState(0);
  const read = useCallback(async (signal: AbortSignal) =>
    optimizationTargets(await library.listCatalog(projectId, signal)), [projectId, revision]);
  const catalog = useInsightRead(read);
  const target = name !== undefined ? { name, version } : catalog?.data?.[0];
  if (target) return <OptimizationFlow key={JSON.stringify([projectId, target.name, target.version])}
    {...props} name={target.name} version={target.version} targets={catalog?.data ?? []}
    catalogError={catalog && 'error' in catalog ? errorMessage(catalog.error) : undefined} retry={() => retry(n => n + 1)} />;
  return <>
    <WorkspaceTopBar title={t(k + 'title')} />
    <PageContainer className="gap-4 text-sm">
      <InsightReadState state={catalog} loading={t('optimization.skillOptimization.loadingSkills')} />
      {catalog && 'error' in catalog && <Button className="self-start" variant="outline" onClick={() => retry(n => n + 1)}>
        {t('evaluation.experimentWorkspace.refresh')}</Button>}
      {catalog?.data && <section className={box + ' flex min-h-64 flex-col items-center justify-center gap-3 text-center'}>
        <h2 className="text-base font-semibold">{t(k + 'noTargets')}</h2>
        <p className={muted}>{t(k + 'noTargetsHint')}</p>
        <Button asChild><Link href="/config/skills">{t('nav.skillManagement')}</Link></Button>
      </section>}
    </PageContainer>
  </>;
}

function OptimizationPicker({ targets, name, version, busy }: {
  targets: Target[]; name: string; version: number; busy: boolean;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const skillId = useId();
  const versionId = useId();
  const current = targets.find(row => row.name === name);
  const go = (skill: string, revision: number) => router.push('/skill-opt/' + encodeURIComponent(skill) + '/' + revision);
  return <div className="flex w-full max-w-full flex-wrap items-end gap-3 sm:w-auto">
    <div className="grid min-w-0 flex-1 gap-1 text-xs font-medium sm:w-56 sm:flex-none">
      <label htmlFor={skillId}>{t('evaluation.flow.skillLabel')}</label>
      <ChoiceSelect id={skillId} label={t('evaluation.flow.skillLabel')} className="w-full" value={name} disabled={busy || !targets.length}
        onValueChange={value => {
          const skill = targets.find(row => row.name === value);
          if (skill) go(skill.name, skill.version);
        }}>
        {!current && <option value={name}>{name}</option>}
        {targets.map(row => <option key={row.name} value={row.name}>{row.name}</option>)}
      </ChoiceSelect>
    </div>
    <div className="grid gap-1 text-xs font-medium">
      <label htmlFor={versionId}>{t(k + 'targetVersion')}</label>
      <ChoiceSelect id={versionId} label={t(k + 'targetVersion')} className="min-w-28 sm:min-w-32" value={version}
        disabled={busy || !current} onValueChange={value => go(name, Number(value))}>
        {!current?.versions.includes(version) && <option value={version}>v{version}</option>}
        {current?.versions.map(v => <option key={v} value={v}>v{v}</option>)}
      </ChoiceSelect>
    </div>
  </div>;
}

function OptimizationFlow({ projectId, name, version, initialTask, initialDiagnosis, initialFinding, initialPlan, targets, catalogError, retry }: OptimizationProps & {
  name: string; version: number; targets: Target[]; catalogError?: string; retry(): void;
}) {
  const { t, localeTag } = useI18n();
  const router = useRouter();
  const [catalog, setCatalog] = useState<WorkbenchExperimentCatalog>();
  const { experiments, executionTargets = [] } = catalog ?? {};
  const deviceRequest = useRef<AbortController | undefined>(undefined);
  const [refreshStatus, setRefreshStatus] = useState({ loading: false, message: '', failed: false });
  const [faults, setFaults] = useState<SourceFinding[]>();
  const [faultError, setFaultError] = useState(false);
  const [choices, setChoices] = useState<Map<string, boolean>>(() => new Map());
  const [records,setRecords] = useState<SkillCandidate[]>();
  const [id,setId] = useState(initialTask);
  const [step,setStep] = useState<number>();
  const [draft,setDraft] = useState<{points: Omit<SourceFinding, 'digest'>[]; constraints: string}>();
  const [resume,setResume] = useState<{ plan: VerificationSettings; review: boolean }>();
  const [edits,update] = useState<Record<string,string>>({});
  const [showHistory, setShowHistory] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [revision,reload] = useState(0);
  const [previous,setPrevious] = useState<string[]>();
  const [batch, setBatch] = useState<TeamPlan>();
  const [fresh,setFresh] = useState(0);
  const pending = useRef<AbortController | undefined>(undefined);
  const retryKey = useRef<{payload:string; key:string} | undefined>(undefined);
  const path = '/skill-opt/' + encodeURIComponent(name) + '/' + version;
  const record = records?.find(row => row.id === id);
  const pendingPlatform = record?.status === 'pending_retest' && record.verificationMode !== 'manual';
  const reviewPlan = pendingPlatform && resume?.review ? resume.plan : undefined;
  // The initial proposal is synchronous. Show the result step while waiting for its task ID.
  const starting = busy && !record && !!draft;
  const status = starting ? 'optimizing' : record?.status;
  const { phase, availableThrough } = optimizationProgress(status, starting ? undefined : step, Boolean(draft) && step !== 1,
    record?.verificationMode === 'manual' || !!reviewPlan);
  const history = records?.filter(row => !!row.workflow) ?? [];
  const ready = !!records && !!experiments && !!faults;
  const incoming = initialDiagnosis && !fresh && !record;
  const indexes = initialPlan ? batch?.selection.findings ?? [] : initialFinding === undefined ? undefined : [initialFinding];
  const linked = incoming ? faults?.filter(p => p.diagnosisId === initialDiagnosis &&
    (!indexes || p.team && p.findingIndex !== undefined && indexes.includes(p.findingIndex))) : undefined;
  const missingLink = incoming && indexes && (!indexes.length || indexes.length !== linked?.length);
  const running = history.some(row => row.status === 'retesting' || row.status === 'optimizing');
  const readTasks = useCallback((signal: AbortSignal) => candidates.list(projectId, name, version, {}, signal),
    [projectId, name, version]);
  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    Promise.all([candidates.diagnosisPoints(projectId, name, version, signal),
      initialPlan && initialDiagnosis ? api.listTeamPlans(projectId, initialDiagnosis, signal) : undefined,
      initialPlan ? api.getVersion(projectId, name, version, signal) : undefined,
    ]).then(([points, plans, base]) => {
      if (signal.aborted) return;
      const plan = plans?.plans.find(item => item.id === initialPlan && item.name === name &&
        item.version === version && item.skill.digest === base?.skill.digest);
      setBatch(plan);
      setFaultError(false);
      setFaults(points);
    }).catch(() => {
      if (!signal.aborted) { setFaultError(true); setFaults(known => known ?? []); }
    });
    Promise.all([evaluation.experiments(projectId, {name,version}, signal),readTasks(signal)])
      .then(([catalog,tasks]) => {
        if (signal.aborted) return;
        setCatalog(catalog); setRecords(tasks);
      }).catch(e => { if (!signal.aborted) setError(errorMessage(e)); });
    return () => { request.abort(); pending.current?.abort(); deviceRequest.current?.abort(); };
  },[version,name,projectId,readTasks,revision,initialPlan,initialDiagnosis]);

  useEffect(() => {
    if (!running || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const tasks = await readTasks(controller.signal);
        if (!controller.signal.aborted) { setRecords(tasks); setError(''); }
      } catch(e) { if (!controller.signal.aborted) setError(errorMessage(e)); }
      if (!controller.signal.aborted) timer = setTimeout(poll,2500);
    }
    timer = setTimeout(poll,1500);
    return () => { clearTimeout(timer); controller.abort(); };
  },[running,busy,readTasks]);

  // A failed round can contain both completed and failed experiments created since page load.
  const missingOutcomes = record?.status === 'retest_failed' && record.workflow?.current?.ids.some(experimentId =>
    !experiments?.some(item => item.id === experimentId && ['completed', 'failed', 'cancelled'].includes(item.status)));
  useEffect(() => {
    if (!missingOutcomes) return;
    const controller = new AbortController();
    evaluation.experiments(projectId, { name, version }, controller.signal).then(catalog => {
      if (controller.signal.aborted) return;
      setCatalog(catalog);
    }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [missingOutcomes, id, projectId, name, version]);

  function navigate(task?: SkillCandidate, selection?: string[]) {
    const url = task ? path + '?task=' + encodeURIComponent(task.id) : window.location.pathname;
    if (task && window.location.pathname !== path) router.replace(url, { scroll: false });
    else window.history.replaceState(null, '', url);
    setDraft(undefined); setResume(undefined); setChoices(new Map());
    deviceRequest.current?.abort();
    setRefreshStatus({ loading: false, message: '', failed: false });
    setId(task?.id); setStep(undefined); setShowHistory(false); setPrevious(selection);
    setError(''); setFresh(v => v + 1); update({}); retryKey.current = undefined;
  }
  function run(payload: unknown, action: (key:string, signal:AbortSignal) => Promise<string | undefined>) {
    if (pending.current) return;
    const request = new AbortController();
    const { signal } = request;
    const input = JSON.stringify(payload);
    const key = retryKey.current?.payload === input ? retryKey.current.key : createCandidateRequestKey();
    retryKey.current = {payload:input,key};
    pending.current = request; setBusy(true); setError('');
    void (async() => {
      try {
        const taskId = await action(key, signal);
        const tasks = await readTasks(signal);
        if (signal.aborted) return;
        const task = tasks.find(row => row.id === taskId);
        if (!task?.workflow) throw new Error(t(k + 'missingTask'));
        setRecords(tasks); navigate(task);
      } catch(e) { if (!signal.aborted) setError(errorMessage(e)); }
      finally { if (pending.current === request) { pending.current = undefined; setBusy(false); } }
    })();
  }
  function startOptimization(plan?: VerificationSettings) {
    if (!draft) return;
    const { points, constraints } = draft;
    const refs = points.map(sourcePointRef).filter(ref => ref !== undefined);
    if (!refs.length || refs.length !== points.length) {
      setError(t(k + 'stale'));
      return;
    }
    run([refs, constraints, plan], async (key, signal) => {
      const { skill } = await api.getVersion(projectId, name, version, signal);
      const task = await api.proposeFromExperiments(projectId, skill, refs, key, constraints || undefined, signal, plan ? 'platform' : 'manual');
      if (!plan) return task.id;
      try {
        await api.verifySources(projectId, task.id, plan, key + '-verify', undefined, signal);
      } catch (failure) {
        // A saved candidate can be resumed without generating or dispatching it twice.
        const tasks = await readTasks(signal);
        const saved = tasks.find(row => row.id === task.id);
        if (!signal.aborted && saved?.workflow) {
          setRecords(tasks);
          navigate(saved);
          if (saved.status === 'pending_retest') setResume({ plan, review: false });
          else return task.id;
        }
        throw failure;
      }
      return task.id;
    });
  }
  function verify(plan:VerificationSettings) {
    if (!record) return;
    run([record.id,plan,edits],async(key,signal) => {
      let files: Record<string,string> | undefined;
      if (Object.keys(edits).length) {
        const detail = await api.getVersion(projectId,name,version,signal,true);
        if (!detail.fileContents) throw new Error(t(k + 'stale'));
        files = draftFiles(detail.fileContents,record.diff ?? [],edits);
      }
      await api.verifySources(projectId,record.id,plan,key,files,signal);
      return record.id;
    });
  }
  async function download() {
    if (pending.current || !record) return;
    const request = new AbortController();
    pending.current = request; setBusy(true); setError('');
    try {
      const zip = await candidates.download(projectId, name, version, { candidateId:record.id }, request.signal);
      if (!request.signal.aborted) saveSkillZip(zip, name, record.candidateVersionLabel + '-' + record.id.slice(-8));
    } catch (e) {
      if (!request.signal.aborted) setError(errorMessage(e));
    } finally {
      if (pending.current === request) { pending.current = undefined; setBusy(false); }
    }
  }
  function retryVerification() {
    if (!record) return;
    const plan = record.workflow?.settings;
    if (!plan || !record.canRetryVerification) { jump(2); return; }
    run(['retry',record.id,plan], async(key,signal) => {
      await api.verifySources(projectId,record.id,plan,key,undefined,signal);
      return record.id;
    });
  }
  const again = () => navigate(undefined,record?.workflow?.points.map(p => p.id));
  async function refreshDevices(automatic = false) {
    deviceRequest.current?.abort();
    const request = new AbortController();
    deviceRequest.current = request;
    setRefreshStatus({ loading: true, message: '', failed: false });
    try {
      const updated = await evaluation.experiments(projectId, { name, version }, request.signal);
      if (request.signal.aborted) return;
      setCatalog(updated);
      const changed = JSON.stringify(updated.executionTargets) !== JSON.stringify(executionTargets);
      const message = automatic ? '' : t(k + (changed ? 'devicesUpdated' : 'devicesUnchanged'),
        { time: new Date().toLocaleTimeString(localeTag, { hour12: false }) });
      setRefreshStatus({ loading: false, message, failed: false });
    } catch {
      if (!request.signal.aborted) setRefreshStatus({ loading: false, message: t(k + 'deviceRefreshFailed'), failed: true });
    }
  }
  function choose(sources: { id: string }[], checked: boolean) {
    setChoices(current => {
      const next = new Map(current);
      for (const source of sources) next.set(source.id, checked);
      return next;
    });
  }
  function removeFindings(sources: { id: string }[]) {
    if (!draft || record || busy) return;
    const excluded = new Set(sources.map(source => source.id));
    const points = draft.points.filter(point => !excluded.has(point.id));
    choose(sources, false);
    setDraft(points.length ? { ...draft, points } : undefined);
    jump(points.length ? 2 : 1);
  }
  const jump = (value: number) => {
    setStep(value); setError('');
  };
  const labels = ['points','strategy','confirmResults','release'].map(v => t(k + v));
  const canPublish = availableThrough === 4;
  return <>
    <WorkspaceTopBar title={t(k + 'title')} actions={<>
      {id && <Button size="sm" variant="outline" disabled={busy} onClick={() => navigate()}><Plus />{t(k + 'new')}</Button>}
      <Button size="sm" variant="outline" disabled={!history.length || busy} onClick={() => setShowHistory(true)}>
        <History />{t(k + 'history', { count:history.length })}</Button>
    </>} />
    <PageContainer className="gap-4 text-sm [&>*]:shrink-0">
      {!id && phase === 1 && <OptimizationPicker targets={targets} name={name} version={version} busy={busy} />}
      {catalogError && <div role="alert" className="rounded-md bg-error-subtle p-3 text-error">{catalogError}
        <button className={link + ' ml-3'} onClick={retry}>{t('evaluation.experimentWorkspace.refresh')}</button>
      </div>}
      {error && <div role="alert" className="rounded-md bg-error-subtle p-3 text-error">{error}
        <button className={link + ' ml-3'} disabled={busy} onClick={() => { setError(''); reload(v => v + 1); }}>
          {t('evaluation.experimentWorkspace.refresh')}</button>
      </div>}
      {faultError && !record && <div role="alert" className="rounded-md bg-warning-subtle p-3 text-warning">{t(k + 'faultUnavailable')}
        <button className={link + ' ml-3'} disabled={busy} onClick={() => reload(v => v + 1)}>{t('evaluation.experimentWorkspace.refresh')}</button>
      </div>}
      {!ready && !error && <p role="status">{t('common.loading')}</p>}
      {ready && id && !record?.workflow && <p role="alert">{t(k + 'missingTask')}</p>}
      {ready && (!id || record?.workflow) && <>
        {record && <div className="flex flex-wrap items-center gap-3">
          <h2 title={record.id} className="break-all text-base font-semibold">
            #{record.id.slice(-8)} · {name} · v{version}{phase !== 2 && <> → {record.candidateVersionLabel}</>}
          </h2>
          <span className={tag}>{taskLabel(t, record)}</span>
          <button className={link + ' ml-auto'} disabled={busy} onClick={() => setShowHistory(true)}>{t(k + 'switch')}</button>
        </div>}
        <div><ExperimentStepper currentStep={phase} disabled={busy} availableThrough={availableThrough}
          completedThrough={record?.status === 'published' ? 4 : availableThrough - 1}
          summaries={[]} labels={labels} onNavigate={jump} /></div>
        <div hidden={phase !== 1}>
          {missingLink && <p role="alert" className={box}>{t('team.invalidSource')}</p>}
          {!missingLink && <ExperimentFindings key={record?.id ?? batch?.id ?? fresh} faults={faults}
            initialConstraints={incoming ? batch?.selection.constraints : undefined} choices={choices} choose={choose}
            initial={previous ?? linked?.map(p => p.id)}
            confirmed={record?.workflow?.points} next={() => jump(2)} busy={busy}
            onConfirm={(points, constraints) => {
              setDraft({ points, constraints }); jump(2);
              if (points.some(point => point.traceSource)) void refreshDevices(true);
            }} />}
          {initialDiagnosis && linked?.some(p => p.team) && <RelatedTeamSkills projectId={projectId} runId={initialDiagnosis} />}
        </div>
        {!record && draft && <div hidden={phase !== 2} className="space-y-4">
          <h2 className="font-semibold">{name} · v{version}</h2>
          <VerificationPlan points={draft.points} experiments={experiments} targets={executionTargets} remove={removeFindings}
            refresh={() => refreshDevices()} refreshStatus={refreshStatus}
            busy={busy} back={() => jump(1)} verify={startOptimization} offline={draft.points.some(p => p.team) ? undefined : () => startOptimization()} />
        </div>}
        {record?.workflow && phase === 2 && (pendingPlatform ?
          <VerificationPlan key={record.id} points={record.workflow.points} experiments={experiments} busy={busy}
            targets={executionTargets} refresh={() => refreshDevices()} refreshStatus={refreshStatus} initial={resume?.plan ?? record.workflow.settings}
            resume back={() => jump(1)} verify={plan => { setResume({ plan, review: true }); jump(3); }} />
          : <StrategySummary record={record} devices={verificationDevices(executionTargets)} experiments={experiments} next={() => jump(3)} />)}
        {phase === 3 && status === 'optimizing' && <section role="status" className={box + ' flex items-center gap-4'}>
          <LoaderCircle aria-hidden className="size-5 shrink-0 motion-safe:animate-spin text-primary" />
          <div>
            <h2 className="font-semibold">{t(k + 'optimizing')}</h2>
            <p className={muted + ' mt-1'}>{t(k + 'optimizingHint', { name, version })}</p>
          </div>
        </section>}
        {record && phase === 3 && status !== 'optimizing' && (reviewPlan ? <>
          <SettingsSummary settings={reviewPlan} />
          <fieldset disabled={busy} className="min-w-0">
            <CandidateDraft record={record} edits={edits} update={update} editable />
          </fieldset>
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => jump(2)}>{t(k + 'previous')}</Button>
            <Button disabled={busy || !record.diff?.length || record.diff.some(file =>
              file.path === 'SKILL.md' && !(edits[file.path] ?? file.after)?.trim())}
              onClick={() => verify(reviewPlan)}>{t(k + (busy ? 'processing' : 'verify'))}</Button>
          </div>
        </> : <>
          <VerificationResults key={record.id + record.status} record={record} experiments={experiments} targets={executionTargets}
            next={() => jump(4)} restart={again} busy={busy}
            download={download}
            retry={record.canRetryVerification ? retryVerification : undefined}
            confirm={() => run(['manual',record.id], async(_,signal) => {
              await candidates.confirmManual(projectId, name, record.id, signal);
              return record.id;
            })}
            cancel={() => {
              if (!window.confirm(t(k + 'confirmCancel'))) return;
              run(['cancel',record.id],async(_,signal) => {
                await candidates.abandon(projectId,name,record.id,signal); return record.id;
              });
            }} />
          <CandidateDraft record={record} edits={edits} update={update} />
        </>)}
        {record && phase === 4 && canPublish && <PublishResult record={record} busy={busy} publish={() =>
          run(['publish',record.id],async(_,signal) => {
            await candidates.publish(projectId,name,record.id,signal); return record.id;
          })} />}
      </>}
      {ready && showHistory && <OptimizationRecords records={history} open={row => navigate(row)} close={() => setShowHistory(false)} />}
    </PageContainer>
  </>;
}

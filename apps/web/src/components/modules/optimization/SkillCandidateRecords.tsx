'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { Download, Undo2, Upload } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { TeamVerificationNotice } from '@/components/modules/evaluation/TeamRetest';
import { Button } from '@/components/shared/ui/button';
import { canRecheckStaticQuality, createSkillCandidateClient, type CandidateRetest, type SkillCandidate, type SkillCandidateStatus } from '@/lib/api/modules/optimization/skill-candidates';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { verificationStatusLabel, type OptimizationSkill } from '@/lib/api/modules/optimization/optimization';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { downloadSkillZip, saveSkillZip } from '@/lib/modules/optimization/download-skill-zip';
import { cn } from '@/lib/shared/utils';
import { CandidateDiffPreview } from './CandidateDiffPreview';
import type { OptimizationIteration } from '@/lib/api/modules/optimization/skill-optimization-session';
import { isRepairSession } from '@/lib/api/modules/optimization/skill-optimization-session';
import { DraftVerification } from './DraftVerification';

const api = createSkillCandidateClient();
const library = createSkillLibraryClient();
export const statusLabels = (t: Translate): Record<SkillCandidateStatus, string> => ({
  optimizing: t('optimization.skillCandidateRecords.optimizing'), pending_retest: t('optimization.skillCandidateRecords.awaitingRetest'), retesting: t('optimization.skillCandidateRecords.retesting'), retest_passed: t('optimization.skillCandidateRecords.retestPassed'),
  retest_failed: t('optimization.skillCandidateRecords.retestFailed'), retest_cancelled: t('optimization.skillCandidateRecords.retestCancelled'), published: t('optimization.skillCandidateRecords.published'),
  abandoned: t('optimization.skillCandidateRecords.abandoned'), optimization_failed: t('optimization.skillCandidateRecords.optimizationFailed'), optimization_cancelled: t('optimization.skillCandidateRecords.optimizationCancelled'),
});
const actionable = new Set<SkillCandidateStatus>(['pending_retest', 'retest_passed', 'retest_failed', 'retest_cancelled']);

function ExperimentLink({ id, label }: { id: string; label: string }) {
  return <Link className="text-primary hover:underline" href={`/experiments/${encodeURIComponent(id)}`}>{label}</Link>;
}

function CandidatePublishDialog({ projectId, name, record, busy, publishing, failure, close, confirm }: {
  projectId: string;
  name: string;
  record: SkillCandidate;
  busy: boolean;
  publishing: () => boolean;
  failure?: { error: unknown };
  close: () => void;
  confirm: () => void;
}) {
  const { t, localeTag } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const failureAlert = useRef<HTMLParagraphElement>(null);
  const title = useId();
  const description = useId();
  const [active, setActive] = useState<{ version: number } | { error: unknown }>();

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    function preventCancellation(event: Event) {
      if (publishing()) event.preventDefault();
    }
    function preventEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && publishing()) event.preventDefault();
    }
    element.addEventListener('cancel', preventCancellation);
    document.addEventListener('keydown', preventEscape, true);
    if (!element.open) element.showModal();
    cancelButton.current?.focus();
    return () => {
      element.removeEventListener('cancel', preventCancellation);
      document.removeEventListener('keydown', preventEscape, true);
    };
  }, [publishing]);
  useEffect(() => {
    if (!busy) dialog.current?.removeAttribute('closedby');
  }, [busy]);
  useEffect(() => {
    if (failure) failureAlert.current?.focus();
  }, [failure]);
  useEffect(() => {
    const controller = new AbortController();
    library.getSkill(projectId, name, controller.signal).then(
      skill => { if (!controller.signal.aborted) setActive({ version: skill.activeVersion }); },
      error => { if (!controller.signal.aborted) setActive({ error }); },
    );
    return () => controller.abort();
  }, [projectId, name]);

  return <dialog ref={dialog} aria-labelledby={title} aria-describedby={description} aria-busy={busy}
    onClose={close}
    onClick={event => { if (!publishing() && event.target === event.currentTarget) dialog.current?.close(); }}
    className="m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-auto rounded-xl border border-border bg-card text-foreground shadow-xl backdrop:bg-black/35">
    <form className="space-y-4 p-5" onSubmit={event => {
      event.preventDefault();
      if (publishing()) return;
      dialog.current?.setAttribute('closedby', 'none');
      confirm();
    }}>
      <div className="space-y-2">
        <h2 id={title} className="text-base font-semibold">{t('optimization.skillCandidateRecords.publishDialogTitle')}</h2>
        <p id={description} className="break-words text-xs leading-5 text-foreground-secondary">
          {t('optimization.skillCandidateRecords.publishDialogDescription', { candidate: record.candidateVersionLabel })}
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-2 rounded-md bg-background-secondary p-3 text-xs">
        <dt className="text-foreground-muted">{t('optimization.skillCandidateRecords.publishDialogActiveVersion')}</dt>
        <dd className="text-right font-semibold">{active ? 'version' in active ? `v${active.version}` : '—' : t('common.loading')}</dd>
        <dt className="text-foreground-muted">{t('optimization.skillCandidateRecords.publishDialogPublishedVersion')}</dt>
        <dd className="text-right font-semibold text-primary">{t('optimization.skillCandidateRecords.publishDialogAssignedOnPublish')}</dd>
        <dt className="text-foreground-muted">{t('optimization.skillCandidateRecords.publishDialogStatusAfterPublish')}</dt>
        <dd className="text-right font-semibold text-warning">{t('optimization.skillCandidateRecords.externalVerificationPending')}</dd>
        <dt className="text-foreground-muted">{t('optimization.skillCandidateRecords.publishDialogChangedFiles')}</dt>
        <dd className="text-right font-semibold">{record.diff?.length.toLocaleString(localeTag) ?? '—'}</dd>
      </dl>
      <p className="rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs leading-4 text-warning">
        {t('optimization.skillCandidateRecords.publishDialogVerificationReminder')}
      </p>
      {active && 'error' in active && <p role="status" className="break-words text-xs text-foreground-muted">{errorMessage(active.error)}</p>}
      {failure && <p ref={failureAlert} role="alert" tabIndex={-1} className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button ref={cancelButton} type="button" size="sm" variant="outline" disabled={busy}
          onClick={() => { if (!publishing()) dialog.current?.close(); }}>{t('common.cancel')}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t(busy
          ? 'optimization.skillCandidateRecords.processingCandidate' : 'optimization.skillCandidateRecords.publishDialogConfirm')}</Button>
      </div>
    </form>
  </dialog>;
}

type CandidatePublication = { record: SkillCandidate; trigger: HTMLButtonElement };
type CandidateAction = 'retest' | 'publish' | 'abandon' | 'passed' | 'failed' | 'activate' | 'download';

export interface CandidateRequest {
  id: string;
  publishTrigger?: HTMLButtonElement;
}

export interface WorkbenchDraftHistory {
  sessionId: string;
  candidateId?: string;
  entries: readonly OptimizationIteration[];
  baselineFiles: Readonly<Record<string, string>>;
  selectedNumber?: number;
  select(draftNumber?: number): void;
  render(draft: OptimizationIteration): ReactNode;
  onCandidateMatch?(record?: SkillCandidate): void;
}

export function candidateMatchesDraft(record: SkillCandidate, draft: OptimizationIteration, baseline: Readonly<Record<string, string>>) {
  if (record.summary !== draft.summary || !record.diff?.length) return false;
  const changed = new Set([...Object.keys(baseline), ...Object.keys(draft.files)]
    .filter(path => baseline[path] !== draft.files[path]));
  return changed.size === record.diff.length && record.diff.every(file =>
    changed.has(file.path) && (file.after ?? undefined) === draft.files[file.path]);
}

export function SkillCandidateRecords({ projectId, name, version, sessionId, revision, workbench = false, previewVisible = true, draftHistory, requestedCandidate, focusRecordId }: {
  projectId: string;
  name: string;
  version: number;
  sessionId?: string;
  revision?: number;
  workbench?: boolean;
  previewVisible?: boolean;
  focusRecordId?: string;
  draftHistory?: WorkbenchDraftHistory;
  requestedCandidate?: CandidateRequest;
}) {
  const { t, localeTag } = useI18n();
  const [records, setRecords] = useState<SkillCandidate[]>();
  const [sessionCandidateIds, setSessionCandidateIds] = useState<ReadonlySet<string>>();
  const draftCandidateId = draftHistory?.candidateId;
  const draftSessionId = draftCandidateId ? undefined : draftHistory?.sessionId;
  useEffect(() => {
    if (requestedCandidate) selectRecord(requestedCandidate.id);
  }, [requestedCandidate]);
  const [publishedSkill, setPublishedSkill] = useState<OptimizationSkill>();
  const [failure, setFailure] = useState<{ error: unknown }>();
  const [readFailure, setReadFailure] = useState<{ error: unknown }>();
  const [publishedReadFailure, setPublishedReadFailure] = useState<{ error: unknown }>();
  const [refresh, setRefresh] = useState(0);
  const [poll, setPoll] = useState(0);
  const [reading, setReading] = useState(true);
  const [pending, setPending] = useState<{ id: string; action: CandidateAction }>();
  const [publication, setPublication] = useState<CandidatePublication>();
  const [publishFailure, setPublishFailure] = useState<{ error: unknown }>();
  const [outcome, setOutcome] = useState<{ id: string; retest?: CandidateRetest; publishedVersion?: number; abandoned?: true }>();
  const [selectedRecordId, selectRecord] = useState<string>();
  const [fragmentId, setLinkedCandidateId] = useState('');
  const linkedCandidateId = focusRecordId ?? fragmentId;
  const linkedReportHeading = useRef<HTMLHeadingElement>(null);
  const locatedCandidateId = records?.find(record => record.id === linkedCandidateId)?.id;
  const hasActiveCandidate = !!records?.some(record => record.status === 'optimizing' || record.status === 'retesting');
  const publishedVersions = records?.flatMap(record => record.publishedVersion ?? []).join(',') ?? '';
  const retryRead = !(readFailure?.error instanceof ApiRequestError) || readFailure.error.details.retryable;
  const focusedCandidateId = useRef<string>(undefined);
  const operation = useRef<AbortController | null>(null);
  const publishing = useCallback(() => Boolean(operation.current), []);
  const returnFocus = useRef<CandidatePublication>(undefined);
  const handledPublication = useRef<CandidateRequest>(undefined);
  useEffect(() => {
    const trigger = requestedCandidate?.publishTrigger;
    if (!trigger || handledPublication.current === requestedCandidate || pending) return;
    const record = records?.find(item => item.id === requestedCandidate.id);
    if (record?.status !== 'retest_passed') return;
    handledPublication.current = requestedCandidate;
    setPublishFailure(undefined);
    setPublication({ record, trigger });
  }, [pending, records, requestedCandidate]);
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    if (workbench) return;
    function readLink() {
      const fragment = window.location.hash.slice(1);
      try {
        setLinkedCandidateId(decodeURIComponent(fragment));
      } catch {
        setLinkedCandidateId(fragment);
      }
    }
    readLink();
    window.addEventListener('hashchange', readLink);
    return () => window.removeEventListener('hashchange', readLink);
  }, [workbench]);
  useEffect(() => {
    if (!locatedCandidateId) {
      focusedCandidateId.current = undefined;
      return;
    }
    const heading = linkedReportHeading.current;
    if (!previewVisible || !heading || locatedCandidateId === focusedCandidateId.current) return;
    focusedCandidateId.current = locatedCandidateId;
    heading.closest('li')?.scrollIntoView({ block: 'start', inline: 'nearest' });
    heading.focus({ preventScroll: true });
  }, [locatedCandidateId, previewVisible]);
  useEffect(() => {
    if (publication || !returnFocus.current) return;
    const { record, trigger } = returnFocus.current;
    returnFocus.current = undefined;
    if (trigger.isConnected) trigger.focus();
    else document.getElementById(record.id)?.querySelector<HTMLElement>('[data-published-candidate]')?.focus();
  }, [publication]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setReading(true);
    const scoped = draftSessionId ? api.list(projectId, name, version, { sessionId: draftSessionId }, signal) : undefined;
    Promise.all([api.list(projectId, name, version, { sessionId }, signal), scoped?.catch(() => undefined)])
      .then(([items, sessionCandidates]) => {
        if (!signal.aborted) {
          setRecords(items);
          setSessionCandidateIds(sessionCandidates && new Set(sessionCandidates.map(item => item.id)));
          setReadFailure(undefined);
        }
      }, error => {
        if (signal.aborted) return;
        if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) {
          setRecords(undefined);
          setSessionCandidateIds(undefined);
          setPublishedSkill(undefined);
          setPublication(undefined);
        }
        setReadFailure({ error });
      }).finally(() => { if (!signal.aborted) setReading(false); });
    return () => controller.abort();
  }, [projectId, name, version, sessionId, refresh, revision, poll, draftSessionId, draftCandidateId, requestedCandidate]);
  useEffect(() => {
    if (!hasActiveCandidate || reading || !retryRead || pending || !previewVisible) return;
    let timer: number | undefined;
    function schedule() {
      window.clearTimeout(timer);
      if (document.visibilityState === 'visible') timer = window.setTimeout(() => setPoll(value => value + 1), 3_000);
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [hasActiveCandidate, reading, retryRead, pending, previewVisible, poll]);
  useEffect(() => {
    if (!publishedVersions) {
      setPublishedSkill(undefined);
      setPublishedReadFailure(undefined);
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    library.getSkill(projectId, name, signal).then(skill => {
      if (signal.aborted) return;
      setPublishedSkill(skill);
      setPublishedReadFailure(undefined);
    }, error => {
      if (signal.aborted) return;
      setPublishedSkill(undefined);
      setPublishedReadFailure({ error });
    });
    return () => controller.abort();
  }, [projectId, name, publishedVersions, refresh, revision]);

  function closePublication() {
    returnFocus.current = publication;
    setPublication(undefined);
    setPublishFailure(undefined);
  }

  async function act(record: SkillCandidate, action: CandidateAction) {
    if (operation.current) return;
    if (action === 'abandon' && !window.confirm(t('optimization.skillCandidateRecords.abandonThisCandidateItsChangesWillRemainIn'))) return;
    if (action === 'activate' && !window.confirm(t('optimization.skillCandidateRecords.confirmActivatePublishedVersion', { version: record.publishedVersion }))) return;
    if (workbench && (action === 'passed' || action === 'failed') && !window.confirm(t(
      action === 'passed' ? 'optimization.skillCandidateRecords.confirmVerificationPassed' : 'optimization.skillCandidateRecords.confirmVerificationFailed',
      { name, version: record.publishedVersion },
    ))) return;
    const controller = new AbortController();
    operation.current = controller;
    const signal = controller.signal;
    setPending({ id: record.id, action });
    setFailure(undefined);
    setPublishFailure(undefined);
    setOutcome(undefined);
    let refreshRecords = action !== 'publish' && action !== 'download';
    try {
      if (action === 'retest') {
        const retest = await api.retest(projectId, name, record.id, signal);
        if (!signal.aborted) {
          setRecords(items => items?.map(item => item.id === record.id
            ? { ...item, retest, error: undefined, status: retest.passed ? 'retest_passed' : 'retest_failed' }
            : item));
          setOutcome({ id: record.id, retest });
        }
      } else if (action === 'publish') {
        const publishedVersion = await api.publish(projectId, name, record.id, signal);
        if (!signal.aborted) {
          setOutcome({ id: record.id, publishedVersion });
          setRecords(items => items?.map(item => item.id === record.id ? { ...item, status: 'published', publishedVersion } : item));
          closePublication();
          refreshRecords = true;
        }
      } else if (action === 'abandon') {
        await api.abandon(projectId, name, record.id, signal);
        if (!signal.aborted) {
          setOutcome({ id: record.id, abandoned: true });
          setRecords(items => items?.map(item => item.id === record.id ? { ...item, status: 'abandoned' } : item));
        }
      } else if (action === 'download') {
        if (record.publishedVersion != null) await downloadSkillZip(projectId, name, record.publishedVersion, signal);
        else {
          const zip = await api.download(projectId, name, record.baseVersion, { candidateId: record.id }, signal);
          if (!signal.aborted) saveSkillZip(zip, name, 'v' + record.baseVersion + '-candidate-' + record.id.slice(-8));
        }
      } else if (record.publishedVersion != null) {
        if (action === 'activate') await library.activate(projectId, name, record.publishedVersion, signal);
        else await library.recordExternalVerification(projectId, name, record.publishedVersion, action, signal);
        const skill = await library.getSkill(projectId, name, signal);
        if (!signal.aborted) setPublishedSkill(skill);
      }
    } catch (error) {
      if (!signal.aborted) {
        if (action === 'publish') setPublishFailure({ error });
        else setFailure({ error });
      }
    } finally {
      operation.current = null;
      if (!signal.aborted) {
        setPending(undefined);
        if (refreshRecords) setRefresh(value => value + 1);
      }
    }
  }

  const labels = statusLabels(t);
  const draftMatches = new Map<number, SkillCandidate>();
  if (draftHistory) {
    const { entries, baselineFiles } = draftHistory;
    const latest = entries.at(-1);
    for (const draft of entries) {
      const candidate = draft === latest && draftCandidateId
        ? records?.find(record => record.id === draftCandidateId)
        : records?.find(record => sessionCandidateIds?.has(record.id) && candidateMatchesDraft(record, draft, baselineFiles));
      if (candidate) draftMatches.set(draft.draftNumber, candidate);
    }
  }
  const latestDraftNumber = draftHistory?.entries.at(-1)?.draftNumber;
  const matchedCandidate = latestDraftNumber === undefined ? undefined : draftMatches.get(latestDraftNumber);
  const onCandidateMatch = draftHistory?.onCandidateMatch;
  useEffect(() => { onCandidateMatch?.(matchedCandidate); }, [onCandidateMatch, matchedCandidate]);
  const drafts = draftHistory?.entries.filter(draft => !draftMatches.has(draft.draftNumber)) ?? [];
  const chosenNumber = draftHistory?.selectedNumber;
  const matched = chosenNumber === undefined ? undefined : draftMatches.get(chosenNumber);
  const selected = matched ?? records?.find(record => record.id === selectedRecordId) ?? records?.[0];
  const selectedDraft = drafts.find(draft => draft.draftNumber === chosenNumber) ?? (selected ? undefined : drafts[0]);
  const recordCount = (records?.length ?? 0) + drafts.length;
  const historyLabel = t('optimization.skillCandidateRecords.allRecords', { count: recordCount.toLocaleString(localeTag) });
  const candidateTime = new Intl.DateTimeFormat(localeTag, { dateStyle: 'short', timeStyle: 'medium' });
  const targetVersion = (record: SkillCandidate) => record.publishedVersion == null
    ? record.candidateVersionLabel : `v${record.publishedVersion}`;
  const transition = (record: SkillCandidate) => `v${record.baseVersion} → ${targetVersion(record)}`;
  const recordStatus = (record: SkillCandidate) => pending?.id === record.id && pending.action === 'retest' ? 'retesting' : record.status;

  function renderRecord(record: SkillCandidate) {
    const publishedVersion = record.publishedVersion != null
      ? publishedSkill?.versions.find(version => version.version === record.publishedVersion) : undefined;
    const verification = publishedVersion?.externalVerification;
    const activeVersion = publishedVersion !== undefined && publishedSkill?.activeVersion === publishedVersion.version;
    const latestOutcome = outcome?.id === record.id ? outcome : undefined;
    const status = recordStatus(record);
    const retest = status === 'retesting' ? undefined : record.retest;
    const retestExperimentId = status === 'retesting' ? undefined : retest?.experimentId ?? record.retestExperimentId;
    const quality = record.verification
      ? record.verification.blockingFindings || record.verification.missingReferences.length ? 'staticQualityFailed' : 'staticQualityPassed'
      : 'staticQualityUnavailable';
    const sources = <div className="flex flex-wrap items-center gap-2 text-xs">
        {record.sourceDiagnosisId && <Link className="text-primary hover:underline"
          href={`/diagnosis/runs/${encodeURIComponent(record.sourceDiagnosisId)}`}>{t('optimization.skillCandidateRecords.sourceDiagnosis')}</Link>}
        {record.sourceExperimentId && <ExperimentLink id={record.sourceExperimentId} label={t('optimization.skillCandidateRecords.sourceExperiment')} />}
        {retestExperimentId && retestExperimentId !== record.sourceExperimentId &&
          <ExperimentLink id={retestExperimentId} label={t('optimization.skillCandidateRecords.retestExperiment')} />}
        {record.publishedVersion != null && <Link className="text-primary hover:underline" data-published-candidate
          href={`/skill-detail?${new URLSearchParams({ name, version: String(record.publishedVersion) })}`}>{t('optimization.skillCandidateRecords.viewPublishedV')}{record.publishedVersion}
        </Link>}
      </div>;
    const actions = <div className="flex flex-wrap items-center gap-2">
        {workbench && record.publishedVersion != null && <Button type="button" size="sm" variant="outline" disabled={!!pending}
          onClick={() => void act(record, 'download')}>
          <Download className="size-3.5" aria-hidden />
          {t('optimization.skillCandidateRecords.downloadPublishedZip', { version: record.publishedVersion })}
        </Button>}
        {verification && publishedSkill?.canManage && !activeVersion && <>
          {verification.status !== 'passed' && <Button size="sm" variant="outline" disabled={!!pending}
            onClick={() => void act(record, 'passed')}>{t('optimization.skillCandidateRecords.recordVerificationPassed')}</Button>}
          {verification.status !== 'failed' && <Button size="sm" variant="outline" disabled={!!pending}
            onClick={() => void act(record, 'failed')}>{t('optimization.skillCandidateRecords.recordVerificationFailed')}</Button>}
          {verification.status === 'passed' && <Button size="sm" variant="outline" disabled={!!pending}
            onClick={() => void act(record, 'activate')}>{t('optimization.skillCandidateRecords.activatePublishedVersion')}</Button>}
        </>}
        {actionable.has(record.status) && <>
          <Button type="button" size="sm" variant="outline" disabled={!!pending} onClick={() => void act(record, 'download')}>
            <Download className="size-3.5" aria-hidden />
            {t('optimization.skillCandidateRecords.downloadCandidateZip')}
          </Button>
          {canRecheckStaticQuality(record) && <Button size="sm" variant="outline" disabled={!!pending}
            onClick={() => void act(record, 'retest')}>{t(status === 'retesting'
              ? 'optimization.skillCandidateRecords.retestInProgress'
              : 'optimization.skillCandidateRecords.recheckStaticQuality')}</Button>}
          <Button size="sm" variant={workbench ? 'default' : 'outline'} className={workbench ? 'h-8 px-3 font-medium' : undefined}
            disabled={!!pending || Boolean((record.sourceDiagnosisId || isRepairSession(record.id)) && status !== 'retest_passed')} onClick={event => {
              setPublishFailure(undefined);
              setPublication({ record, trigger: event.currentTarget });
            }}>
            {workbench && <Upload className="size-3.5" aria-hidden />}
            {workbench ? t('optimization.skillCandidateRecords.publishCandidateVersion', { version: record.candidateVersionLabel })
              : t('optimization.skillCandidateRecords.publishForValidation')}
          </Button>
          <Button size="sm" variant="outline" disabled={!!pending} onClick={() => void act(record, 'abandon')}>
            {workbench && <Undo2 className="size-3.5" aria-hidden />}{t('optimization.skillCandidateRecords.abandonCandidate')}
          </Button>
        </>}
      </div>;
    return <li key={workbench ? 'selected' : record.id} id={record.id} data-candidate-report={workbench ? '' : undefined}
      className={cn('min-w-0 scroll-mt-4 text-sm',
        workbench ? 'space-y-3 p-4' : 'space-y-2 rounded-md border border-border p-3 target:border-primary',
        !workbench && locatedCandidateId === record.id && 'border-primary')}>
      {workbench ? <div className="flex flex-wrap items-center gap-2">
        <h4 className="min-w-0 break-words font-medium">{t('optimization.skillCandidateRecords.reportTitle', { transition: transition(record) })}</h4>
        <span className="rounded bg-background-secondary px-1.5 py-0.5 text-xs text-foreground-secondary">{labels[status]}</span>
      </div> : <h4 ref={record.id === locatedCandidateId ? linkedReportHeading : undefined}
        tabIndex={record.id === locatedCandidateId ? -1 : undefined}
        className="break-words font-medium">{record.candidateVersionLabel} · {labels[status]}</h4>}
      {workbench ? <>
        {actions}
        <section className="overflow-hidden rounded-md border border-border">
          <h5 className="border-b border-border bg-background-secondary px-3 py-1.5 text-xs font-medium text-foreground-muted">
            {t('optimization.skillCandidateRecords.optimizationSummary')}
          </h5>
          <p className="max-h-64 min-h-20 overflow-y-auto whitespace-pre-wrap break-words px-3 py-3 text-xs leading-relaxed">
            {record.summary || '—'}
          </p>
        </section>
        <dl className="grid grid-cols-3 gap-2">
          {([
            ['optimization.skillCandidateRecords.baseline', `v${record.baseVersion}`],
            ['optimization.skillCandidateRecords.candidate', targetVersion(record)],
            ['optimization.skillCandidateRecords.staticQuality', t('optimization.skillCandidateRecords.' + quality)],
          ] as const).map(([label, value]) => <div key={label} className="min-w-0 rounded-md border border-border p-2">
            <dt className="text-xs text-foreground-muted">{t(label)}</dt>
            <dd className="mt-1 break-all font-medium">{value}</dd>
          </div>)}
        </dl>
      </> : <p className="whitespace-pre-wrap break-words">{record.summary}</p>}
      {record.requiresTeamRetest && <TeamVerificationNotice />}
      {!record.requiresTeamRetest && actionable.has(status) && (record.sourceExperimentId || record.sourceDiagnosisId) &&
        <p className="text-xs text-foreground-secondary">{t('optimization.skillCandidateRecords.manualEvaluationHint')}</p>}
      {record.verification && <DraftVerification verification={record.verification} />}
      {verification && <p role="status">{t(verificationStatusLabel[verification.status])}</p>}
      {activeVersion && <p role="status">{t('optimization.skillCandidateRecords.activePublishedVersion')}</p>}
      {retest && <p role={latestOutcome?.retest ? 'status' : undefined} className="break-words text-xs text-foreground-secondary">
        {t('optimization.skillCandidateRecords.retestSummary', {
          result: t(retest.passed ? 'optimization.skillCandidateRecords.passed' : 'optimization.skillCandidateRecords.failed'),
          before: retest.sourceScore.toLocaleString(localeTag, { maximumFractionDigits: 2 }),
          after: retest.candidateScore.toLocaleString(localeTag, { maximumFractionDigits: 2 }),
        })}
      </p>}
      {retest && !retest.passed && <div className="space-y-1 break-words text-xs leading-5 text-error">
        {retest.rulesRegressed && <p>{t('skillWorkbench.repair.rulesRegressed')}</p>}
        {retest.candidateScore < retest.sourceScore && <p>{t('skillWorkbench.repair.scoreRegressed')}</p>}
        {retest.blockingIssues === undefined && isRepairSession(record.id) && <p>{t('skillWorkbench.repair.noDetails')}</p>}
        {!!retest.blockingIssues?.length && <details>
          <summary className="cursor-pointer">{t('skillWorkbench.repair.remaining', { count: retest.blockingIssues.length })}</summary>
          <ul className="max-h-48 list-disc overflow-y-auto pl-4 text-foreground-secondary">
            {retest.blockingIssues.map((issue, i) => <li key={i}><code>{issue.path}</code> · {issue.summary}</li>)}
          </ul>
        </details>}
      </div>}
      {record.error && status !== 'retesting' && <p role="alert" className="break-words text-error">{errorMessage(new ApiRequestError(500, record.error))}</p>}
      {record.diff?.length ? <CandidateDiffPreview files={record.diff} expanded={workbench} /> : workbench && (
        <section className="rounded-md border border-border">
          <h5 className="border-b border-border px-3 py-2 font-medium">{t('optimization.skillCandidateRecords.diffVersionTitle')}</h5>
          <p className="p-4 text-center text-xs text-foreground-muted">{t('optimization.parity.noFileChanges')}</p>
        </section>
      )}
      {sources}
      {!workbench && actions}
      {pending?.id === record.id && <p role="status" className="text-foreground-muted">{t('optimization.skillCandidateRecords.processingCandidate')}</p>}
      {latestOutcome?.publishedVersion !== undefined && <p role="status">
        {t('optimization.skillCandidateRecords.publishedV')}{latestOutcome.publishedVersion}{t('optimization.skillCandidateRecords.awaitingExternalValidation')}
      </p>}
      {latestOutcome?.abandoned && <p role="status">{t('optimization.skillCandidateRecords.candidateAbandoned')}</p>}
    </li>;
  }

  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{t(workbench ? 'skillWorkbench.copilot.optimization' : 'optimization.skillCandidateRecords.optimizationCandidates')}</h3>
      <Button size="sm" variant="outline" disabled={!!pending} onClick={() => setRefresh(value => value + 1)}>{t('optimization.skillCandidateRecords.refreshCandidates')}</Button>
    </div>
    {readFailure && <p role="alert" className="break-words text-sm text-error">{errorMessage(readFailure.error)}</p>}
    {publishedReadFailure && <p role="alert" className="break-words text-sm text-error">{errorMessage(publishedReadFailure.error)}</p>}
    {failure && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    {records && linkedCandidateId && !locatedCandidateId && !readFailure &&
      <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillCandidateRecords.linkedReportUnavailable')}</p>}
    {!records && !readFailure && <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillCandidateRecords.loadingCandidates')}</p>}
    {records && !recordCount && <p className="text-sm text-foreground-muted">{t('optimization.skillCandidateRecords.thisVersionHasNoCandidates')}</p>}
    {workbench && <p className="text-xs text-foreground-muted">{t('optimization.skillCandidateRecords.workbenchHistoryHint')}</p>}
    {workbench && recordCount > 0 && <div className="@container overflow-hidden rounded-lg border border-border bg-card">
      <div className="grid min-w-0 @min-[520px]:grid-cols-[minmax(160px,34%)_minmax(0,1fr)]">
        <nav aria-label={historyLabel}
          className="max-h-52 overflow-y-auto border-b border-border bg-background-secondary p-2 @min-[520px]:max-h-none @min-[520px]:border-r @min-[520px]:border-b-0">
          <p className="px-2 py-1.5 text-xs text-foreground-muted">{historyLabel}</p>
          <div className="space-y-1">
            {drafts.map(draft => <button key={draft.draftNumber} type="button"
              aria-pressed={draft.draftNumber === selectedDraft?.draftNumber} onClick={() => draftHistory?.select(draft.draftNumber)}
              className="block w-full rounded-md border border-transparent p-2 text-left text-xs hover:bg-card aria-pressed:border-primary aria-pressed:bg-card">
              <strong>v{version} → {t('optimization.diagnosisCopilot.draftLabel', { number: draft.draftNumber })}</strong>
              <span className="mt-1 line-clamp-2 break-words text-foreground-muted">{draft.summary}</span>
            </button>)}
            {records?.map(record => <button key={record.id} type="button" data-candidate-record={record.id}
              aria-pressed={!selectedDraft && record.id === selected?.id} onClick={() => {
                selectRecord(record.id);
                draftHistory?.select(undefined);
              }}
              className="block w-full rounded-md border border-transparent p-2 text-left text-xs hover:bg-card aria-pressed:border-primary aria-pressed:bg-card">
              <span className="flex flex-wrap items-center gap-1.5">
                <strong className="break-all">{transition(record)}</strong>
                <span className="rounded bg-background-secondary px-1 text-foreground-muted">{labels[recordStatus(record)]}</span>
              </span>
              <span className="mt-1 line-clamp-2 break-words text-foreground-muted">{record.summary}</span>
              {record.createdAt && <time className="mt-1 block text-foreground-muted" dateTime={record.createdAt}>
                {candidateTime.format(new Date(record.createdAt))}
              </time>}
            </button>)}
          </div>
        </nav>
        {selectedDraft ? draftHistory?.render(selectedDraft) : selected && <ul className="min-w-0">{renderRecord(selected)}</ul>}
      </div>
    </div>}
    {!workbench && records && records.length > 0 && <ul className="space-y-2">{records.map(renderRecord)}</ul>}
    {publication && <CandidatePublishDialog key={publication.record.id} projectId={projectId} name={name} record={publication.record}
      busy={pending?.id === publication.record.id} publishing={publishing} failure={publishFailure} close={closePublication}
      confirm={() => void act(publication.record, 'publish')} />}
  </section>;
}

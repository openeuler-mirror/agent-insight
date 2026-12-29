'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { Download } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { TeamVerificationNotice } from '@/components/modules/evaluation/TeamRetest';
import { Button } from '@/components/shared/ui/button';
import { createSkillCandidateClient, type CandidateRetest, type SkillCandidate, type SkillCandidateStatus } from '@/lib/api/modules/optimization/skill-candidates';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { verificationStatusLabel, type OptimizationSkill } from '@/lib/api/modules/optimization/optimization';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { downloadSkillZip, saveSkillZip } from '@/lib/modules/optimization/download-skill-zip';
import { CandidateDiffPreview } from './CandidateDiffPreview';
import { DraftVerification } from './DraftVerification';

const api = createSkillCandidateClient();
const library = createSkillLibraryClient();
export const statusLabels = (t: Translate): Record<SkillCandidateStatus, string> => ({
  manual_verified: t('optimization.experiments.manualVerified'),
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

export function SkillCandidateRecords({ projectId, name, version, diagnosisId, revision }: {
  projectId: string;
  name: string;
  version: number;
  diagnosisId: string;
  revision: number;
}) {
  const { t, localeTag } = useI18n();
  const [records, setRecords] = useState<SkillCandidate[]>();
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
  const hasActiveCandidate = !!records?.some(record => record.status === 'optimizing' || record.status === 'retesting');
  const publishedVersions = records?.flatMap(record => record.publishedVersion ?? []).join(',') ?? '';
  const retryRead = !(readFailure?.error instanceof ApiRequestError) || readFailure.error.details.retryable;
  const operation = useRef<AbortController | null>(null);
  const publishing = useCallback(() => Boolean(operation.current), []);
  const returnFocus = useRef<CandidatePublication>(undefined);
  useEffect(() => () => operation.current?.abort(), []);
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
    api.list(projectId, name, version, { diagnosisId }, signal)
      .then(items => {
        if (!signal.aborted) {
          setRecords(items);
          setReadFailure(undefined);
        }
      }, error => {
        if (signal.aborted) return;
        if (error instanceof ApiRequestError && [401, 403, 404].includes(error.status)) {
          setRecords(undefined);
          setPublishedSkill(undefined);
          setPublication(undefined);
        }
        setReadFailure({ error });
      }).finally(() => { if (!signal.aborted) setReading(false); });
    return () => controller.abort();
  }, [projectId, name, version, diagnosisId, refresh, revision, poll]);
  useEffect(() => {
    if (!hasActiveCandidate || reading || !retryRead || pending) return;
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
  }, [hasActiveCandidate, reading, retryRead, pending, poll]);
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
    if ((action === 'passed' || action === 'failed') && !window.confirm(t(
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
  const candidateTime = new Intl.DateTimeFormat(localeTag, { dateStyle: 'short', timeStyle: 'medium' });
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
    const sources = <div className="flex flex-wrap items-center gap-2 text-xs">
        {record.sourceExperimentId && <ExperimentLink id={record.sourceExperimentId} label={t('optimization.skillCandidateRecords.sourceExperiment')} />}
        {retestExperimentId && retestExperimentId !== record.sourceExperimentId &&
          <ExperimentLink id={retestExperimentId} label={t('optimization.skillCandidateRecords.retestExperiment')} />}
        {record.publishedVersion != null && <Link className="text-primary hover:underline" data-published-candidate
          href={`/skill-detail?${new URLSearchParams({ name, version: String(record.publishedVersion) })}`}>{t('optimization.skillCandidateRecords.viewPublishedV')}{record.publishedVersion}
        </Link>}
      </div>;
    const actions = <div className="flex flex-wrap items-center gap-2">
        {record.publishedVersion != null && <Button type="button" size="sm" variant="outline" disabled={!!pending}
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
          {!record.requiresTeamRetest && record.hasRetestableSource && <Button size="sm" variant="outline" disabled={!!pending}
            onClick={() => void act(record, 'retest')}>{t(status === 'retesting'
              ? 'optimization.skillCandidateRecords.retestInProgress'
              : 'optimization.skillCandidateRecords.retest')}</Button>}
          {!record.requiresTeamRetest && status === 'retest_passed' && <Button size="sm" disabled={!!pending}
            onClick={event => {
              setPublishFailure(undefined);
              setPublication({ record, trigger: event.currentTarget });
            }}>
            {t('optimization.skillCandidateRecords.publishForValidation')}
          </Button>}
          <Button size="sm" variant="outline" disabled={!!pending} onClick={() => void act(record, 'abandon')}>
            {t('optimization.skillCandidateRecords.abandonCandidate')}
          </Button>
        </>}
      </div>;
    return <li key={record.id} id={record.id} className="min-w-0 space-y-2 rounded-md border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="break-words font-medium">{record.candidateVersionLabel} · {labels[status]}</h4>
        {record.createdAt && <time className="text-xs text-foreground-muted" dateTime={record.createdAt}>
          {candidateTime.format(new Date(record.createdAt))}
        </time>}
      </div>
      <p className="whitespace-pre-wrap break-words">{record.summary}</p>
      {record.requiresTeamRetest && actionable.has(status) && status !== 'retest_passed' && <TeamVerificationNotice />}
      {!record.requiresTeamRetest && actionable.has(status) && !record.hasRetestableSource && status !== 'retest_passed' &&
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
      {record.error && status !== 'retesting' && <p role="alert" className="break-words text-error">{errorMessage(new ApiRequestError(500, record.error))}</p>}
      {!!record.diff?.length && <CandidateDiffPreview files={record.diff} editor />}
      {sources}
      {actions}
      {pending?.id === record.id && <p role="status" className="text-foreground-muted">{t('optimization.skillCandidateRecords.processingCandidate')}</p>}
      {latestOutcome?.publishedVersion !== undefined && <p role="status">
        {t('optimization.skillCandidateRecords.publishedV')}{latestOutcome.publishedVersion}{t('optimization.skillCandidateRecords.awaitingExternalValidation')}
      </p>}
      {latestOutcome?.abandoned && <p role="status">{t('optimization.skillCandidateRecords.candidateAbandoned')}</p>}
    </li>;
  }

  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="break-all text-xs text-foreground-secondary">{name} · v{version}</span>
      <Button size="sm" variant="outline" disabled={!!pending || reading} onClick={() => setRefresh(value => value + 1)}>
        {t('optimization.skillCandidateRecords.refreshCandidates')}
      </Button>
    </div>
    {readFailure && <p role="alert" className="break-words text-sm text-error">{errorMessage(readFailure.error)}</p>}
    {publishedReadFailure && <p role="alert" className="break-words text-sm text-error">{errorMessage(publishedReadFailure.error)}</p>}
    {failure && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    {!records && !readFailure && <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillCandidateRecords.loadingCandidates')}</p>}
    {records && !records.length && <p className="text-sm text-foreground-muted">{t('optimization.skillCandidateRecords.thisVersionHasNoCandidates')}</p>}
    {records && records.length > 0 && <ul className="space-y-2">{records.map(renderRecord)}</ul>}
    {publication && <CandidatePublishDialog key={publication.record.id} projectId={projectId} name={name} record={publication.record}
      busy={pending?.id === publication.record.id} publishing={publishing} failure={publishFailure} close={closePublication}
      confirm={() => void act(publication.record, 'publish')} />}
  </section>;
}

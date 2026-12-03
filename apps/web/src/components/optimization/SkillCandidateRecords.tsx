'use client';

import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { createSkillCandidateClient, type CandidateRetest, type SkillCandidate, type SkillCandidateStatus } from '@/lib/api/skill-candidates';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { verificationStatusLabel, type OptimizationSkill } from '@/lib/api/optimization';
import { createSkillLibraryClient } from '@/lib/api/skill-library';

const api = createSkillCandidateClient();
const library = createSkillLibraryClient();
const statusLabels = (t: Translate): Record<SkillCandidateStatus, string> => ({
  optimizing: t('optimization.skillCandidateRecords.optimizing'), pending_retest: t('optimization.skillCandidateRecords.awaitingRetest'), retesting: t('optimization.skillCandidateRecords.retesting'), retest_passed: t('optimization.skillCandidateRecords.retestPassed'),
  retest_failed: t('optimization.skillCandidateRecords.retestFailed'), retest_cancelled: t('optimization.skillCandidateRecords.retestCancelled'), published: t('optimization.skillCandidateRecords.published'),
  abandoned: t('optimization.skillCandidateRecords.abandoned'), optimization_failed: t('optimization.skillCandidateRecords.optimizationFailed'), optimization_cancelled: t('optimization.skillCandidateRecords.optimizationCancelled'),
});
const actionable = new Set<SkillCandidateStatus>(['pending_retest', 'retest_passed', 'retest_failed', 'retest_cancelled']);

function ExperimentLink({ id, label }: { id: string; label: string }) {
  return <Link className="text-primary hover:underline" href={`/experiments/${encodeURIComponent(id)}`}>{label}</Link>;
}

function DiffPreview({ files }: { files: NonNullable<SkillCandidate['diff']> }) {
  const { t } = useI18n();
  return <details className="space-y-2 text-sm">
    <summary className="cursor-pointer font-medium">{t('optimization.skillCandidateRecords.viewFileChanges')}</summary>
    <ul className="space-y-2">
      {files.map((file, position) => <li key={`${file.path}:${position}`} className="space-y-1">
        <details>
          <summary className="cursor-pointer break-all font-mono">{file.path}</summary>
          <div className="grid min-w-0 gap-2 md:grid-cols-2">
            {[[t('optimization.skillCandidateRecords.before'), file.before], [t('optimization.skillCandidateRecords.after'), file.after]].map(([heading, content]) => (
              <section key={heading} className="min-w-0 space-y-1">
                <h4 className="text-xs font-medium">{heading}</h4>
                <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-all rounded border border-border p-2">{content ?? '—'}</pre>
              </section>
            ))}
          </div>
        </details>
      </li>)}
    </ul>
  </details>;
}

export function SkillCandidateRecords({ projectId, name, version, sessionId, revision }: {
  projectId: string;
  name: string;
  version: number;
  sessionId?: string;
  revision?: number;
}) {
  const { t } = useI18n();
  const [records, setRecords] = useState<SkillCandidate[]>();
  const [publishedSkill, setPublishedSkill] = useState<OptimizationSkill>();
  const [failure, setFailure] = useState<{ error: unknown }>();
  const [readFailure, setReadFailure] = useState<{ error: unknown }>();
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState<string>();
  const [outcome, setOutcome] = useState<{ id: string; retest?: CandidateRetest; publishedVersion?: number; abandoned?: true }>();
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    api.list(projectId, name, version, sessionId, controller.signal).then(
      async items => {
        if (controller.signal.aborted) return;
        setRecords(items);
        const skill = items.some(record => record.publishedVersion != null)
          ? await library.getSkill(projectId, name, controller.signal) : undefined;
        if (!controller.signal.aborted) {
          setPublishedSkill(skill);
          setReadFailure(undefined);
        }
      },
    ).catch(error => { if (!controller.signal.aborted) setReadFailure({ error }); });
    return () => controller.abort();
  }, [projectId, name, version, sessionId, refresh, revision]);

  async function act(record: SkillCandidate, action: 'retest' | 'publish' | 'abandon' | 'passed' | 'failed' | 'activate') {
    if (operation.current) return;
    if (action === 'publish' && !window.confirm(t('optimization.skillCandidateRecords.publishThisCandidateForExternalValidationTheActive'))) return;
    if (action === 'abandon' && !window.confirm(t('optimization.skillCandidateRecords.abandonThisCandidateItsChangesWillRemainIn'))) return;
    if (action === 'activate' && !window.confirm(t('optimization.skillCandidateRecords.confirmActivatePublishedVersion', { version: record.publishedVersion }))) return;
    const controller = new AbortController();
    operation.current = controller;
    const signal = controller.signal;
    setPending(record.id);
    setFailure(undefined);
    setOutcome(undefined);
    try {
      if (action === 'retest') {
        const retest = await api.retest(projectId, name, record.id, signal);
        if (!signal.aborted) setOutcome({ id: record.id, retest });
      } else if (action === 'publish') {
        const publishedVersion = await api.publish(projectId, name, record.id, signal);
        if (!signal.aborted) {
          setOutcome({ id: record.id, publishedVersion });
          setRecords(items => items?.map(item => item.id === record.id ? { ...item, status: 'published', publishedVersion } : item));
        }
      } else if (action === 'abandon') {
        await api.abandon(projectId, name, record.id, signal);
        if (!signal.aborted) {
          setOutcome({ id: record.id, abandoned: true });
          setRecords(items => items?.map(item => item.id === record.id ? { ...item, status: 'abandoned' } : item));
        }
      } else if (record.publishedVersion != null) {
        if (action === 'activate') await library.activate(projectId, name, record.publishedVersion, signal);
        else await library.recordExternalVerification(projectId, name, record.publishedVersion, action, signal);
        const skill = await library.getSkill(projectId, name, signal);
        if (!signal.aborted) setPublishedSkill(skill);
      }
    } catch (error) {
      if (!signal.aborted) setFailure({ error });
    } finally {
      operation.current = null;
      if (!signal.aborted) {
        setPending(undefined);
        setRefresh(value => value + 1);
      }
    }
  }

  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{t('optimization.skillCandidateRecords.optimizationCandidates')}</h3>
      <Button size="sm" variant="outline" disabled={!!pending} onClick={() => setRefresh(value => value + 1)}>{t('optimization.skillCandidateRecords.refreshCandidates')}</Button>
    </div>
    {readFailure && <p role="alert" className="break-words text-sm text-error">{errorMessage(readFailure.error)}</p>}
    {failure && <p role="alert" className="break-words text-sm text-error">{errorMessage(failure.error)}</p>}
    {!records && !readFailure && <p role="status" className="text-sm text-foreground-muted">{t('optimization.skillCandidateRecords.loadingCandidates')}</p>}
    {records?.length === 0 && <p className="text-sm text-foreground-muted">{t('optimization.skillCandidateRecords.thisVersionHasNoCandidates')}</p>}
    {!!records?.length && <ul className="space-y-2">{records.map(record => {
      const publishedVersion = record.publishedVersion != null
        ? publishedSkill?.versions.find(version => version.version === record.publishedVersion) : undefined;
      const verification = publishedVersion?.externalVerification;
      const activeVersion = publishedVersion !== undefined && publishedSkill?.activeVersion === publishedVersion.version;
      return <li key={record.id} id={record.id} className="min-w-0 scroll-mt-4 space-y-2 rounded-md border border-border p-3 text-sm target:border-primary">
        <h4 className="break-words font-medium">{record.candidateVersionLabel} · {statusLabels(t)[record.status]}</h4>
        <p className="whitespace-pre-wrap break-words">{record.summary}</p>
        {verification && <p role="status">{t(verificationStatusLabel[verification.status])}</p>}
        {activeVersion && <p role="status">{t('optimization.skillCandidateRecords.activePublishedVersion')}</p>}
        {record.error && <p role="alert" className="break-words text-error">{errorMessage(new ApiRequestError(500, record.error))}</p>}
        {!!record.diff?.length && <DiffPreview files={record.diff} />}
        <div className="flex flex-wrap items-center gap-2">
          {record.sourceExperimentId && <ExperimentLink id={record.sourceExperimentId} label={t('optimization.skillCandidateRecords.sourceExperiment')} />}
          {record.retestExperimentId && <ExperimentLink id={record.retestExperimentId} label={t('optimization.skillCandidateRecords.retestExperiment')} />}
          {record.publishedVersion != null && <Link className="text-primary hover:underline"
            href={`/skill-detail?${new URLSearchParams({ name, version: String(record.publishedVersion) })}`}>{t('optimization.skillCandidateRecords.viewPublishedV')}{record.publishedVersion}
          </Link>}
          {verification && publishedSkill?.canManage && !activeVersion && <>
            {verification.status !== 'passed' && <Button size="sm" variant="outline" disabled={!!pending}
              onClick={() => void act(record, 'passed')}>{t('optimization.skillCandidateRecords.recordVerificationPassed')}</Button>}
            {verification.status !== 'failed' && <Button size="sm" variant="outline" disabled={!!pending}
              onClick={() => void act(record, 'failed')}>{t('optimization.skillCandidateRecords.recordVerificationFailed')}</Button>}
            {verification.status === 'passed' && <Button size="sm" variant="outline" disabled={!!pending}
              onClick={() => void act(record, 'activate')}>{t('optimization.skillCandidateRecords.activatePublishedVersion')}</Button>}
          </>}
          {actionable.has(record.status) && <>
            {record.hasRetestableSource && <Button size="sm" variant="outline" disabled={!!pending}
              onClick={() => void act(record, 'retest')}>{t('optimization.skillCandidateRecords.retest')}</Button>}
            <Button size="sm" variant="outline" disabled={!!pending} onClick={() => void act(record, 'publish')}>{t('optimization.skillCandidateRecords.publishForValidation')}</Button>
            <Button size="sm" variant="outline" disabled={!!pending} onClick={() => void act(record, 'abandon')}>{t('optimization.skillCandidateRecords.abandonCandidate')}</Button>
          </>}
        </div>
        {pending === record.id && <p role="status" className="text-foreground-muted">{t('optimization.skillCandidateRecords.processingCandidate')}</p>}
        {outcome?.id === record.id && <div role="status" className="space-y-1">
          {outcome.retest && <p>{t('optimization.skillCandidateRecords.retest') + ' '}{outcome.retest.passed ? t('optimization.skillCandidateRecords.passed') : t('optimization.skillCandidateRecords.failed')}{' ' + t('optimization.skillCandidateRecords.baseline') + ' '}{outcome.retest.sourceScore}{' ' + t('optimization.skillCandidateRecords.candidate') + ' '}{outcome.retest.candidateScore}
            {outcome.retest.experimentId && <> · <ExperimentLink id={outcome.retest.experimentId} label={t('optimization.skillCandidateRecords.viewResults')} /></>}
          </p>}
          {outcome.publishedVersion !== undefined && <p>{t('optimization.skillCandidateRecords.publishedV')}{outcome.publishedVersion}{t('optimization.skillCandidateRecords.awaitingExternalValidation')}</p>}
          {outcome.abandoned && <p>{t('optimization.skillCandidateRecords.candidateAbandoned')}</p>}
        </div>}
      </li>;
    })}</ul>}
  </section>;
}

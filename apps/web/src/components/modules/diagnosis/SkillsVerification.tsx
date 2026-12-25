'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { StatusBadge } from '@/components/shared/feedback/StatusBadge';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import { safeUUID } from '@/lib/shared/client/safe-uuid';
import { createExecutionDiagnosisApi } from '@/lib/api/modules/diagnosis/execution-diagnosis';
import type { SkillsResult } from '@/lib/api/modules/diagnosis/execution-diagnosis';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { DiagnosisProgressFeed } from './DiagnosisProgressFeed';

const coverageStatus = { covered: 'success', partial: 'warning', missing: 'error', not_applicable: 'pending' } as const;

export function SkillsVerification({ result, error, submitting, start }: {
  result?: SkillsResult;
  error: unknown;
  submitting: boolean;
  start?(force: boolean): void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const [keyActionsExpanded, setKeyActionsExpanded] = useState(false);
  const contentId = useId();
  const analysis = result?.skillsAnalysis;
  const progress = result?.progress;
  const status = result?.row?.status ?? analysis?.status;
  const running = submitting || status === 'running' || status === 'pending';
  const actions = analysis?.keyActionResults ?? [];
  const suggestions = analysis?.skillSuggestions ?? [];
  const hasUsableData = !running && status === 'done' &&
    (actions.length > 0 || (!start && (suggestions.length > 0 || !!analysis?.reasonText)));
  const failed = !running && (status === 'failed' || error !== undefined);
  const failure = error !== undefined ? errorMessage(error) : result?.row?.error
    ? errorMessage(new ApiRequestError(500, result.row.error)) : undefined;
  const attentionCount = actions.filter(item => item.coverage !== 'covered').length;
  const errorCode = error instanceof ApiRequestError ? error.details.code : undefined;
  const missingAsset = errorCode === 'OPTIMIZATION_RESOURCE_NOT_FOUND';
  const skipped = !running && (status === 'skipped' || missingAsset || errorCode === 'TRACE_DIAGNOSIS_RECORDED_SKILL_REQUIRED');

  useEffect(() => {
    if (!running) return;
    setExpanded(true);
    setKeyActionsExpanded(false);
  }, [running]);

  const title = t('diagnosis.skillsVerification.title');
  const retry = Boolean(analysis || result?.row) || failed;
  const generate = start && <Button variant="outline" size="sm" onClick={() => start(retry)}>
    <Sparkles className="size-3.5" />{retry ? t('diagnosis.skillsVerification.retry') : t('diagnosis.skillsVerification.generate')}
  </Button>;
  const body = <>
    {status !== 'done' && progress && progress.events.length > 0 && <div className="mb-4 border-t border-border pt-4">
      <DiagnosisProgressFeed key={progress.runId} events={progress.events} />
    </div>}
    {failure && <p role="alert" className="mb-3 rounded-md border border-error-border bg-error-subtle p-2 text-xs text-error">{failure}</p>}
    {hasUsableData ? <div className="space-y-3">
      {analysis?.reasonText && <div className="rounded-md border border-border bg-background-secondary p-3">
        <div className="mb-1 text-[10.5px] font-bold tracking-wider text-foreground-muted">{t('diagnosis.skillsVerification.summary')}</div>
        <p className="whitespace-pre-line text-[12.5px] leading-6 text-foreground-muted">{analysis.reasonText}</p>
      </div>}
      {actions.length > 0 && <div className="rounded-md border border-border bg-background-secondary">
        <button type="button" aria-expanded={keyActionsExpanded} onClick={() => setKeyActionsExpanded(value => !value)}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-left outline-none hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
          <span className="text-xs font-bold text-foreground">{t('diagnosis.skillsVerification.actions')}</span>
          <StatusBadge status={attentionCount > 0 ? 'warning' : 'success'} label={String(actions.length)} />
          {attentionCount > 0 && <span className="text-[11px] text-foreground-muted">{t('diagnosis.skillsVerification.attention', { count: attentionCount })}</span>}
          <span className="h-px min-w-4 flex-1 bg-border" />
          {keyActionsExpanded ? <ChevronDown className="size-3.5 shrink-0 text-foreground-muted" /> : <ChevronRight className="size-3.5 shrink-0 text-foreground-muted" />}
        </button>
        {keyActionsExpanded && <div className="space-y-2 border-t border-border p-2.5">
          {actions.map(item => <div key={item.actionId} className="rounded-md border border-border bg-card px-2.5 py-2">
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={coverageStatus[item.coverage]} label={t('diagnosis.skillsVerification.coverage.' + item.coverage)} />
              <span className="text-xs font-semibold text-foreground">{item.actionContent}</span>
            </div>
            {item.traceComparisonAnalysis && <p className="text-[11.5px] leading-5 text-foreground-muted">{item.traceComparisonAnalysis}</p>}
            {item.coverage !== 'covered' && item.coverage !== 'not_applicable' && item.skillImprovementSuggestion &&
              <Suggestion label={t('diagnosis.skillsVerification.suggestion')} text={item.skillImprovementSuggestion} />}
          </div>)}
        </div>}
      </div>}
      {suggestions.length > 0 && <div className="rounded-md border border-border bg-background-secondary">
        <div className="flex items-center gap-2 px-3 py-2.5">
          <span className="text-xs font-bold text-foreground">{t('diagnosis.skillsVerification.suggestions')}</span>
          <StatusBadge status="warning" label={String(suggestions.length)} />
          <span className="h-px min-w-4 flex-1 bg-border" />
        </div>
        <div className="space-y-2 border-t border-border p-2.5">
          {suggestions.map((item, index) => <div key={index} className="rounded-md border border-border bg-card px-2.5 py-2">
            <div className="mb-1 flex flex-wrap items-center gap-1.5">
              <StatusBadge status={item.severity === 'high' ? 'error' : item.severity === 'medium' ? 'warning' : 'success'} label={item.category} />
              <span className="text-xs font-semibold text-foreground">{item.summary}</span>
            </div>
            {item.evidence && <p className="whitespace-pre-line break-words text-[11.5px] leading-5 text-foreground-muted">{item.evidence}</p>}
            <Suggestion label={t('diagnosis.skillsVerification.suggestion')} text={item.improvementSuggestion} />
          </div>)}
        </div>
      </div>}
    </div> : (start || running || status === 'done') && <div className="rounded-md border border-border bg-background-secondary p-3">
      <p className="text-[12.5px] leading-6 text-foreground-muted">
        {running ? t('diagnosis.skillsVerification.generating')
          : status === 'done' ? t('diagnosis.skillsVerification.noActions')
            : t('diagnosis.skillsVerification.empty')}
      </p>
      {generate && !running && <div className="mt-2">{generate}</div>}
    </div>}
    {status === 'done' && progress && progress.events.length > 0 && <details className="mt-4 border-t border-border pt-4" key={progress.runId}>
      <summary className="cursor-pointer text-xs text-foreground-secondary">
        {t('diagnosis.skillsVerification.progress', { count: progress.events.length })}
      </summary>
      <div className="mt-3"><DiagnosisProgressFeed events={progress.events} /></div>
    </details>}
  </>;
  if (!start) {
    // A cluster may have a saved Trace review from before the plan was introduced.
    if (!status && !failure) return null;
    return <details className="border-t border-border px-5 py-4">
      <summary className="cursor-pointer font-medium">
        {t('team.previousReview')}
        <span className="ml-2 text-xs text-foreground-muted">
          {t(failed ? 'diagnosis.skillsVerification.failed' : running ? 'diagnosis.skillsVerification.processing'
            : skipped ? 'diagnosis.skillsVerification.skipped' : 'diagnosis.skillsVerification.available')}
        </span>
      </summary>
      <div className="mt-3">{skipped && <p className="text-xs text-foreground-muted">
        {t(missingAsset ? 'diagnosis.skillsVerification.missingAsset' : 'diagnosis.skillsVerification.unlinkedTrace')}
      </p>}{body}</div>
    </details>;
  }
  return <article className="flex items-start gap-3">
    <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-primary-border bg-primary-subtle text-primary">
      <Sparkles className="size-4" />
    </span>
    <div className="min-w-0 flex-1">
      <p className="mb-1.5 text-[11px] text-foreground-muted">{title} · {t('diagnosis.skillsVerification.independentTask')}</p>
      <div className="max-w-[860px] rounded-lg border border-card-border bg-card p-4 shadow-sm">
        {skipped ? <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-foreground">{title}</span>
            <StatusBadge status="cancelled" label={t('diagnosis.skillsVerification.skipped')} />
          </div>
          <p className="mt-1 text-sm text-foreground-secondary">
            {t(missingAsset ? 'diagnosis.skillsVerification.missingAsset' : 'diagnosis.skillsVerification.unlinkedTrace')}
            {' '}{t('diagnosis.skillsVerification.diagnosisContinues')}
          </p>
          {missingAsset && start && <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button variant="link" size="sm" asChild>
              <Link href="/config/skills">{t('diagnosis.skillsVerification.openSkillManagement')}</Link>
            </Button>
            <Button variant="ghost" size="sm" onClick={() => start(true)}>
              {t('diagnosis.skillsVerification.reviewAgain')}
            </Button>
          </div>}
        </> : <>
          <div className="flex items-start justify-between gap-3">
            <button type="button" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(value => !value)}
              className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
              {expanded ? <ChevronDown className="mt-1 size-3.5 shrink-0 text-foreground-muted" /> : <ChevronRight className="mt-1 size-3.5 shrink-0 text-foreground-muted" />}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-foreground">{title}</span>
                  <StatusBadge status={failed ? 'error' : running ? 'running' : status === 'done' ? 'success' : 'pending'}
                    label={failed ? t('diagnosis.skillsVerification.failed') : running ? t('diagnosis.skillsVerification.processing') : status === 'done' ? t('diagnosis.skillsVerification.available') : t('diagnosis.skillsVerification.pending')} />
                </div>
                {!hasUsableData ? <p className="mt-0.5 text-sm font-bold tracking-tight text-foreground">
                  {running ? t('diagnosis.skillsVerification.generatingTitle') : t('diagnosis.skillsVerification.emptyTitle')}
                </p> : <p className="mt-0.5 text-[11px] text-foreground-muted">
                  {t('diagnosis.skillsVerification.counts', { steps: actions.length, suggestions: suggestions.length })}
                </p>}
              </div>
            </button>
            {!running && generate}
          </div>
          {failure && !expanded && <p role="alert" className="mt-3 break-words text-xs text-error">{failure}</p>}
          <div id={contentId} hidden={!expanded} className="mt-3">
            {body}
          </div>
        </>}
      </div>
    </div>
  </article>;
}

function Suggestion({ label, text }: { label: string; text: string }) {
  return <div className="mt-2 rounded-md border border-success-border bg-success-subtle px-2 py-1.5 text-[11.5px] leading-5 text-success">
    <span className="font-semibold">{label}</span>
    <span className="ml-1 text-foreground-muted">{text}</span>
  </div>;
}

const skillChecks = createExecutionDiagnosisApi();
/** Independent persisted task; a failed or skipped check never blocks diagnosis. */
export function TraceSkillsVerification({ projectId, executionId, readOnly = false }: {
  projectId: string; executionId: string; readOnly?: boolean;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<SkillsResult>();
  const [error, setError] = useState<unknown>();
  const [submitting, setSubmitting] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const operation = useRef<AbortController | null>(null);
  const retryRequest = useRef<{ force: boolean; key: string } | null>(null);
  useEffect(() => {
    setResult(undefined); setError(undefined); setSubmitting(false); retryRequest.current = null;
    return () => { operation.current?.abort(); operation.current = null; };
  }, [projectId, executionId]);
  useEffect(() => {
    if (submitting) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        const value = await skillChecks.skills(projectId, executionId, controller.signal);
        if (controller.signal.aborted) return;
        setResult(value); setError(undefined);
        if (value.row && ['pending', 'running'].includes(value.row.status)) timer = setTimeout(read, 1000);
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure);
          if (failure instanceof ApiRequestError && [401, 403, 404].includes(failure.status)) setResult(undefined);
        }
      }
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId, executionId, submitting, refresh]);
  async function start(force: boolean) {
    if (operation.current) return;
    const controller = operation.current = new AbortController();
    setSubmitting(true); setError(undefined);
    try {
      const request = retryRequest.current ??= { force, key: safeUUID() };
      const value = await skillChecks.runSkills(projectId, executionId, request.force, request.key, controller.signal);
      if (!controller.signal.aborted) { retryRequest.current = null; setResult(value); setRefresh(value => value + 1); }
    } catch (failure) { if (!controller.signal.aborted) setError(failure); }
    finally {
      if (operation.current === controller) {
        operation.current = null;
        if (!controller.signal.aborted) setSubmitting(false);
      }
    }
  }
  if (readOnly) return <SkillsVerification result={result} error={error} submitting={false} />;
  return <section aria-label={t('diagnosis.skillsVerification.title')} className="shrink-0 pt-4">
    <SkillsVerification result={result} error={error} submitting={submitting} start={force => void start(force)} />
  </section>;
}

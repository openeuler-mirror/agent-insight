'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { useI18n } from '@/i18n/provider';
import type { EvaluatorDescriptor, ExperimentResult } from '@/lib/api/modules/evaluation/evaluation';
import { createExperimentManagementApi, type ExperimentManagedResult } from '@/lib/api/modules/evaluation/experiment-management';
import { isNativeWorkbenchExperiment } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { automatedExperimentScore, effectiveExperimentScore } from '@/lib/modules/evaluation/experiment-score';
import { evaluatorFailureMessage } from '@/lib/modules/evaluation/experiment-case-progress';
import { evaluatorLabels } from './EvaluatorCatalog';
import { scoringSummary } from '@/lib/modules/evaluation/evaluation-scoring-evidence';
import { ExperimentComments } from './ExperimentManagement';
import { ScoringEvidence } from './ScoringEvidence';
import { useEvaluationMutation } from './useEvaluationMutation';

const api = createExperimentManagementApi();
const action = 'rounded-md border border-border bg-background-secondary px-[11px] py-[3px] text-[11px] disabled:opacity-50';
const field = 'rounded-md border border-input bg-card px-2 text-xs';

export type CaseScore = ExperimentResult & Partial<Pick<ExperimentManagedResult, 'id' | 'humanBy' | 'humanAt' | 'humanReason' | 'provisional'>>;
export type DiagnosableCaseScore = Extract<CaseScore, { status: 'scored' }> & { id: string };

export function isDiagnosableCaseScore(result: CaseScore): result is DiagnosableCaseScore {
  return result.status === 'scored' && Boolean(result.id) && !result.provisional;
}

function TagChip({ text }: { text: string }) {
  return <span className="rounded-lg bg-background-secondary px-[7px] py-px text-[10.5px] text-foreground-muted">{text}</span>;
}

function VerdictChip({ score, verdict }: { score?: number; verdict?: unknown }) {
  const { t } = useI18n();
  const outcome = verdict === 'pass' || verdict === 'warn' || verdict === 'fail' ? verdict :
    score === undefined ? undefined : score >= 80 ? 'pass' : score >= 60 ? 'warn' : 'fail';
  if (!outcome) return null;
  const { label, tone } = outcome === 'pass' ? { label: 'achieved', tone: 'bg-success-subtle text-success' } :
    outcome === 'warn' ? { label: 'partiallyAchieved', tone: 'bg-warning-subtle text-warning' } :
      { label: 'notAchieved', tone: 'bg-error-subtle text-error' };
  return <span className={`shrink-0 rounded-lg px-[9px] py-[2px] text-[11px] font-semibold ${tone}`}>
    {t('evaluation.caseStyle.' + label)}
  </span>;
}

function ScoreAdjuster({ projectId, id, resultId, result, onChanged, allowRetry }: {
  projectId: string;
  id: string;
  resultId: string;
  result: CaseScore;
  onChanged: () => void;
  allowRetry: boolean;
}) {
  const { t, localeTag } = useI18n();
  const operation = useEvaluationMutation();
  const [score, setScore] = useState('');
  const [reason, setReason] = useState('');
  const [editing, setEditing] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const numeric = Number(score);
  const machineScore = result.status === 'scored' ? automatedExperimentScore(result) : undefined;
  const adjusted = typeof result.humanScore === 'number';
  const manualAdjustmentAvailable = !isNativeWorkbenchExperiment(id);
  const canSave = score.trim() !== '' && Number.isFinite(numeric) && numeric >= 0 && numeric <= 100 && Boolean(reason.trim());

  function save(clear: boolean) {
    if (!clear && !canSave) return;
    void operation.run('score', async signal => {
      await api.updateScore(projectId, id, resultId,
        clear ? { humanScore: null } : { humanScore: numeric, humanReason: reason.trim() }, signal);
      if (signal.aborted) return;
      setEditing(false);
      onChanged();
    });
  }

  return <>
    <div className="mt-[9px] flex flex-wrap items-center gap-[9px]">
      {allowRetry && <button className={action} type="button" disabled={operation.busy} onClick={() => {
        setAccepted(false);
        void operation.run('retry', async (signal, key) => {
          await api.retryResult(projectId, id, resultId, key, signal);
          if (!signal.aborted) {
            setAccepted(true);
            onChanged();
          }
        });
      }}>↻ {t('evaluation.experimentManagement.reEvaluateThisResult')}</button>}
      {manualAdjustmentAvailable && result.status === 'scored' && !editing && <button className={action} type="button" disabled={operation.busy} onClick={() => {
        const score = effectiveExperimentScore(result);
        setScore(score === undefined ? '' : String(Math.round(score * 10) / 10));
        setReason(result.humanReason ?? '');
        operation.clearError();
        setEditing(true);
      }}>{adjusted ? '↻ ' + t('evaluation.caseStyle.adjustManualScore') : '✎ ' + t('evaluation.experimentManagement.adjustScore')}</button>}
      {adjusted && !editing && <p className="break-words text-[11px] text-foreground-muted">
        {t('evaluation.experimentManagement.manualScore', { humanScore: result.humanScore ?? '', humanReason: result.humanReason ?? '',
          humanBy: result.humanBy ?? '', humanAt: result.humanAt ? new Date(result.humanAt).toLocaleString(localeTag) : '' })}
      </p>}
      {accepted && <p role="status" className="text-[11px] text-foreground-muted">{t('evaluation.experimentManagement.reEvaluationSubmitted')}</p>}
    </div>
    {editing && result.status === 'scored' && <form className="mt-[9px] rounded-lg border border-border bg-background-secondary px-[11px] py-[9px]"
      onSubmit={event => { event.preventDefault(); save(false); }}>
      <label className="mb-[7px] flex flex-wrap items-center gap-[9px] text-[11.5px] text-foreground-muted">
        <span>{t('evaluation.experimentManagement.automatedScore', {
          score: machineScore?.toLocaleString(localeTag, { maximumFractionDigits: 1 }) ?? '—',
        })} →</span>
        <input aria-label={t('evaluation.experimentManagement.manualScore2')} type="number" min="0" max="100" step="0.1"
          required className={field + ' h-7 w-[74px]'} value={score} onChange={event => setScore(event.target.value)} disabled={operation.busy} />
        <span>{t('evaluation.experimentManagement.manualScore2')}</span>
      </label>
      <input aria-label={t('evaluation.experimentManagement.reasonForAdjustment')} className={field + ' h-[30px] w-full'}
        value={reason} onChange={event => setReason(event.target.value)} placeholder={t('evaluation.caseStyle.adjustmentPlaceholder')}
        maxLength={1000} required disabled={operation.busy} />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" className="h-auto rounded-md px-[13px] py-1 text-[11.5px]" type="submit" disabled={!canSave || operation.busy}>
          {t('evaluation.caseStyle.saveAdjustment')}
        </Button>
        <button type="button" className={action} disabled={operation.busy} onClick={() => {
          operation.clearError();
          setEditing(false);
        }}>{t('common.cancel')}</button>
        {adjusted && <button type="button" className={action} disabled={operation.busy} onClick={() => {
          if (window.confirm(t('evaluation.experimentManagement.removeThisManualAdjustmentAndRestore'))) save(true);
        }}>{t('evaluation.experimentManagement.removeManualAdjustment')}</button>}
      </div>
    </form>}
    {operation.error && <p role="alert" className="mt-2 break-words text-xs text-error">{operation.error}</p>}
  </>;
}

export function ExperimentCaseScoreCard({ projectId, id, result, descriptor, trajectory, traceId, onChanged, diagnosis, allowRetry = true }: {
  projectId: string;
  id: string;
  result: CaseScore;
  descriptor?: EvaluatorDescriptor;
  trajectory: boolean;
  traceId?: string;
  onChanged: () => void;
  diagnosis?: { checked: boolean; disabled: boolean; select(checked: boolean): void };
  allowRetry?: boolean;
}) {
  const { t, localeTag } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const { key, version } = result.evaluator;
  const score = effectiveExperimentScore(result);
  const adjusted = typeof result.humanScore === 'number' && result.status === 'scored';
  const summary = result.status === 'scored' ? scoringSummary(result.evidence) : undefined;
  const reason = result.status === 'unscored' ? evaluatorFailureMessage(t, result.failureCode, result.reason) : undefined;
  const reasonText = reason === 'EXPERIMENT_CUSTOM_DATASET_INPUT_MISMATCH' ? t('evaluation.experimentCaseDetail.datasetInputMismatch')
    : reason === 'EXPERIMENT_CUSTOM_TOTAL_ABSENT' ? t('evaluation.experimentCaseDetail.noEvaluatorTotal') : reason;
  const customName = typeof result.evidence?.evaluatorName === 'string' ? result.evidence.evaluatorName : undefined;
  const custom = descriptor?.source === 'custom' || Boolean(customName) || key.startsWith('custom-');
  const label = evaluatorLabels(t)[key]?.name ?? descriptor?.name ?? customName ?? key;
  const number = (value: number | undefined) => value?.toLocaleString(localeTag, { maximumFractionDigits: 1 }) ?? '—';
  const labelType = key.startsWith('preset-') ? t('evaluation.experimentParity.source.preset') :
    custom ? t('evaluation.experimentParity.source.custom') : undefined;
  return <li className={`min-w-0 overflow-hidden rounded-[9px] border px-[13px] py-[11px] ${diagnosis?.checked
    ? 'border-primary shadow-[inset_3px_0_0_var(--primary)]' : 'border-border'}`}>
    <div className="flex items-start gap-[7px]">
      {diagnosis && <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary"
        aria-label={t('evaluation.experimentCaseDiagnosis.includeEvaluator', { name: label })}
        checked={diagnosis.checked} disabled={diagnosis.disabled} onChange={event => diagnosis.select(event.target.checked)} />}
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}
        className="flex min-w-0 flex-1 flex-wrap items-center gap-[7px] text-left">
      <span aria-hidden="true" className={`text-xs leading-none text-foreground-muted transition-transform ${expanded ? 'rotate-90' : ''}`}>›</span>
      <span className="break-words text-[12.5px] font-semibold">{label}</span>
      {labelType && <TagChip text={labelType} />}
      <TagChip text={t(trajectory ? 'evaluation.evaluatorLibrary.trajectory' : 'evaluation.evaluatorLibrary.result')} />
      {descriptor?.required.includes('reference') && <TagChip text={t('evaluation.evaluatorLibrary.reference')} />}
      <span className="flex-1" />
      <VerdictChip score={score} verdict={adjusted ? undefined : result.evidence?.verdict} />
      {score !== undefined ? <>
        <span className={`text-xs font-bold ${adjusted ? 'text-warning' : 'text-primary'}`}>
          {t('evaluation.caseStyle.totalScore')}{' '}<strong className="text-[15px]">{number(score)}</strong>
        </span>
        {adjusted && result.status === 'scored' && <span className="text-[10.5px] text-foreground-muted">
          {t('evaluation.caseStyle.adjustedFrom', { score: number(automatedExperimentScore(result)) })}
        </span>}
      </> : <span className="break-words text-[11px] text-foreground-muted">{t(result.status === 'unscored' && result.failureCode ? 'evaluation.ordinaryCaseProgress.state.failed' : 'evaluation.experimentCaseDiagnosis.unscored')}</span>}
      </button>
      {result.evaluationTraceId && /^[a-f0-9]{32}$/.test(result.evaluationTraceId) &&
        <Link href={'/trace/' + encodeURIComponent(result.evaluationTraceId)}
          className="shrink-0 text-xs text-primary hover:underline">
          {t('evaluation.experimentCaseDetail.viewEvaluationTrace')} ↗
        </Link>}
    </div>
    {summary && result.status === 'scored' &&
      <p className="mt-1.5 break-words text-[12.5px] leading-[1.7]">{summary}</p>}
    {result.status === 'unscored' && <p className="mt-1.5 break-words text-xs text-foreground-secondary">
      {result.failureCode === 'SKILL_TRIGGER_ANNOTATION_REQUIRED' ? t('evaluation.experimentCaseDetail.triggerAnnotation')
        : t('evaluation.experimentCaseDetail.unscored', { reason: reasonText ?? result.reason })}
    </p>}
    {expanded && <div className="mt-[9px]">
      <ScoringEvidence evaluatorId={result.evaluator.key} evidence={result.evidence} visibleSummary={result.status === 'scored' ? summary : result.reason}
        traceId={result.traceId ?? traceId} collapsiblePoints />
      <Link href={'/metrics/evaluators/' + encodeURIComponent(key) + '?' + new URLSearchParams({
        version, ...(custom && { custom: '1' }),
      })} className="mt-2 inline-block text-[11px] text-primary hover:underline">{label} · {version}</Link>
      {result.id && !result.provisional && <>
        <ScoreAdjuster projectId={projectId} id={id} resultId={result.id} result={result} onChanged={onChanged} allowRetry={allowRetry} />
        {!isNativeWorkbenchExperiment(id) && <div className="mt-[11px] border-t border-border pt-2.5">
          <ExperimentComments projectId={projectId} id={id} scope={{ resultId: result.id }}
            title={t('evaluation.experimentManagement.resultComments')} inline />
        </div>}
      </>}
    </div>}
  </li>;
}

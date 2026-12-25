'use client';

import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SkillEvaluationDiagnosis } from '@/components/modules/diagnosis/SkillEvaluationDiagnosis';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { SkillEvaluationOverview } from './SkillEvaluationOverview';
import { SkillEvaluationTabs } from './SkillEvaluationTabs';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { selectSkillForEvaluation, skillEvaluationHref } from '@/lib/modules/evaluation/skill-evaluation-navigation';
import { createSpecializedEvaluationApi, type StaticEvaluation } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { BackgroundEvaluationTasks } from './BackgroundEvaluationTasks';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { createWorkbenchEvaluationApi } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { localizedServiceError } from '@/lib/shared/errors/api-request';
import { safeUUID } from '@/lib/shared/client/safe-uuid';
import { StaticComplianceReport, staticCriteria } from './StaticComplianceReport';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createSpecializedEvaluationApi();
const skillsApi = createSkillLibraryClient();
const qualityApi = createWorkbenchEvaluationApi();
const scopeSelectClass = 'h-7 min-w-0 max-w-full appearance-none rounded-full border border-border bg-card pl-2.5 pr-7 text-[13px] font-medium text-foreground hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60';
const evaluationStatus = (t: Translate): Record<string, string> => ({ pending: t('evaluation.skillEvaluation.pendingEvaluation'), running: t('evaluation.skillEvaluation.evaluating'), done: t('evaluation.skillEvaluation.completed'), completed: t('evaluation.skillEvaluation.completed'), failed: t('evaluation.skillEvaluation.failed') });
function StaticResult({ row }: { row: StaticEvaluation }) {
  const { t, localeTag } = useI18n();
  const { high, medium, low } = row.severityHistogram;
  return (
    <div className="space-y-1 text-sm">
      <p>{new Date(row.ranAt).toLocaleString(localeTag)} · {evaluationStatus(t)[row.status] ?? row.status}</p>
      <p className="text-foreground-muted">{t('evaluation.skillEvaluation.issuesHighMediumLow', { issuesCount: row.issuesCount, high: high, medium: medium, low: low })}</p>
      {row.l2Scores?.scores && <dl className="mt-2 flex flex-wrap gap-4">
        {Object.entries(row.l2Scores.scores).map(([key, value]) => (
          <div key={key}><dt className="text-foreground-muted">{t('evaluation.skillStatic.' + key + 'Title')}</dt>
            <dd>{value} / {row.l2Scores?.maximum ?? 100}</dd></div>
        ))}
      </dl>}
      {row.l2Scores?.comments && <ul className="mt-2 space-y-1">
        {Object.entries(row.l2Scores.comments).map(([key, value]) => <li key={key}>{value}</li>)}
      </ul>}
    </div>
  );
}

function StaticEvaluationEmpty({ running, onScan }: { running: boolean; onScan: () => void }) {
  const { t } = useI18n();
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
      <p className="text-sm font-medium">{t('evaluation.skillEvaluation.thisVersionHasNoStaticEvaluation')}</p>
      <Button type="button" size="sm" disabled={running} onClick={onScan}>
        {running ? t('evaluation.skillEvaluation.evaluating2') : t('evaluation.skillStatic.scan')}
      </Button>
    </div>
    <section className="space-y-3 rounded-lg border border-border bg-card p-4" aria-labelledby="skill-static-standards">
      <div>
        <h3 id="skill-static-standards" className="text-sm font-semibold">{t('evaluation.skillStatic.standards')}</h3>
        <p className="mt-1 text-xs text-foreground-muted">{t('evaluation.skillStatic.standardsHelp')}</p>
      </div>
      <ul className="space-y-2">
        {staticCriteria.map(({ key, covered }) => <li key={key}
          className="grid items-center gap-2 rounded-md border border-border bg-background-secondary px-3 py-2 sm:grid-cols-[minmax(8rem,10rem)_1fr_max-content]">
          <h4 className="text-sm font-medium">{t(`evaluation.skillStatic.${key}Title`)}</h4>
          <p className="text-xs leading-relaxed text-foreground-muted">{t(`evaluation.skillStatic.${key}Description`)}</p>
          <span className="w-fit rounded bg-background px-2 py-1 text-xs text-foreground-secondary">
            {t(covered ? 'evaluation.skillStatic.pending' : 'evaluation.skillStatic.modelReview')}
          </span>
        </li>)}
      </ul>
    </section>
  </>;
}

function StaticEvaluationPanel({ projectId, name, version }: { projectId: string; name: string; version: number }) {
  const { t, localeTag } = useI18n();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<{ error: unknown }>();
  const [running, setRunning] = useState(false);
  const request = useRef<AbortController>(undefined);
  const idempotencyKey = useRef<string>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  const read = useCallback((signal: AbortSignal) => api.staticSummary(projectId, name, version, signal), [projectId, name, version, refresh]);
  const result = useInsightRead(read);
  const latest = result?.data?.latest;
  const readDetails = useCallback((signal: AbortSignal) => qualityApi.staticEvaluation(projectId, { name, version }, signal),
    [projectId, name, version, refresh]);
  const details = useInsightRead(readDetails, Boolean(latest));
  const report = details?.data?.evaluation;
  const exactReport = report && report.id === latest?.evaluationId ? report : undefined;
  const mismatch = Boolean(latest && details?.data && !exactReport);
  async function run() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setRunning(true);
    try {
      idempotencyKey.current ??= safeUUID();
      await api.runStatic(projectId, name, version, idempotencyKey.current, controller.signal);
      idempotencyKey.current = undefined;
      if (!controller.signal.aborted) setRefresh(value => value + 1);
    } catch (error) {
      if (!controller.signal.aborted) setError({ error });
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setRunning(false);
    }
  }
  return (
    <section className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-[18px] py-4">
        <div>
          <h2 className="flex flex-wrap items-center gap-2 text-xl font-medium">
            {t('evaluation.skillEvaluation.staticComplianceEvaluation')}
            {latest?.status === 'completed' && <span className="rounded-full border border-primary-border bg-primary-subtle px-2 py-0.5 text-[11px] font-semibold text-primary">
              {t(latest.l2Scores?.maximum === 5 ? 'evaluation.skillStatic.rulesAndModel' : 'evaluation.skillStatic.rulesOnly')}
            </span>}
          </h2>
          <p className="mt-1 text-sm text-foreground-muted">{t('evaluation.skillStatic.subtitle', { name, version })}</p>
          {latest && <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-foreground-muted">
            <time dateTime={latest.ranAt}>{new Date(latest.ranAt).toLocaleString(localeTag)}</time>
            <span>{evaluationStatus(t)[latest.status] ?? latest.status}</span>
            {typeof exactReport?.durationMs === 'number' && <span>{t('evaluation.skillStatic.duration', { seconds: (exactReport.durationMs / 1000).toFixed(2) })}</span>}
          </div>}
        </div>
        <div className="flex flex-wrap gap-2">
          {(result?.error !== undefined || details?.error !== undefined || mismatch) && <Button type="button" variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>
            {t('evaluation.skillEvaluation.refresh')}
          </Button>}
          <Button type="button" variant="outline" size="sm" disabled={running || !result?.data} onClick={() => void run()}>
            {running ? t('evaluation.skillEvaluation.evaluating2') : t('evaluation.skillStatic.rerun')}
          </Button>
          <Button size="sm" asChild><Link href={`/skill-opt/${encodeURIComponent(name)}/${version}`}>
            {t('evaluation.skillStatic.optimize')}
          </Link></Button>
        </div>
      </header>
      {error && <InsightReadState state={error} loading="" />}
      <InsightReadState state={result} loading={t('evaluation.skillEvaluation.loadingStaticEvaluations')} />
      {result?.data && (
        <>
          {latest ? <>
            <InsightReadState state={details} loading={t('evaluation.skillStatic.loadingDetails')} />
            {mismatch && <p role="alert" className="rounded-md border border-warning-border bg-warning-subtle p-3 text-sm text-warning">{t('evaluation.skillStatic.detailsMismatch')}</p>}
            {exactReport?.errorMessage && <p role="alert" className="text-sm text-error">
              {localizedServiceError(exactReport.errorCode ?? '', exactReport.errorMessage)}
              {exactReport.errorCode && ' · ' + exactReport.errorCode}{exactReport.errorId && ' · ' + exactReport.errorId}
            </p>}
            <StaticComplianceReport summary={latest} evaluation={exactReport} />
          </> : <StaticEvaluationEmpty running={running} onScan={() => void run()} />}
          {result.data.history.length > 0 && (
            <details className="rounded-md border border-border p-4">
              <summary className="cursor-pointer text-sm font-medium">{t('evaluation.skillEvaluation.evaluationHistory')}</summary>
              <ul className="mt-3 divide-y divide-border">
                {result.data.history.map(row => <li key={row.evaluationId} className="py-2"><StaticResult row={row} /></li>)}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

export function SkillEvaluation({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const query = useSearchParams();
  const name = query.get('skill') ?? '';
  const versionParam = query.get('version');
  const requestedVersion = versionParam?.trim() ? Number(versionParam) : NaN;
  const version = Number.isSafeInteger(requestedVersion) && requestedVersion >= 0 ? requestedVersion : undefined;
  const staticOpen = query.get('view') === 'static';
  const [cursor, setCursor] = useState<string>();
  const read = useCallback((signal: AbortSignal) => skillsApi.listSkills(projectId, signal, cursor), [projectId, cursor]);
  const result = useInsightRead(read);
  const items = result?.data?.items ?? [];
  const fetchNamed = Boolean(name && !items.some(item => item.name === name));
  const readNamed = useCallback((signal: AbortSignal) => skillsApi.getSkill(projectId, name, signal), [projectId, name]);
  const named = useInsightRead(readNamed, fetchNamed);
  const skill = selectSkillForEvaluation(items, name, named?.data);
  const selectedVersion = skill?.versions.find(item => item.version === version)?.version ?? skill?.activeVersion;
  const selectedName = skill?.name;
  const options = skill && !items.some(item => item.name === skill.name) ? [skill, ...items] : items;
  const versions = skill ? [...new Set([skill.activeVersion, ...skill.versions.map(item => item.version)])].sort((left, right) => right - left) : [];

  const selectScope = useCallback((nextName: string, nextVersion: number | undefined, nextStatic: boolean) => {
    window.history.replaceState(null, '', skillEvaluationHref(nextName, nextVersion, nextStatic));
  }, []);
  useEffect(() => {
    if (selectedName && selectedVersion !== undefined && (name !== selectedName || versionParam !== String(selectedVersion))) {
      selectScope(selectedName, selectedVersion, staticOpen);
    }
  }, [name, selectedName, selectedVersion, selectScope, staticOpen, versionParam]);

  const title = t('evaluation.skillEvaluation.skillEvaluation');
  return (
    <>
      <WorkspaceTopBar titleClassName="mr-0 min-w-0" title={staticOpen ? <span className="flex flex-wrap items-center gap-2">
        <button type="button" className="text-primary hover:underline" onClick={() => selectScope(name, selectedVersion ?? version, false)}>{title}</button>
        <span aria-hidden="true" className="text-foreground-muted">/</span>
        <span>{t('evaluation.skillEvaluation.staticComplianceEvaluation')}</span>
      </span> : title} actions={<div className="mr-auto flex min-w-0 max-w-full flex-wrap items-center gap-2">
        <span className="text-foreground-muted" aria-hidden="true">·</span>
        <div className="relative max-w-[min(220px,calc(100vw-4rem))]">
          <select className={scopeSelectClass} aria-label={t('evaluation.skillEvaluation.switchSkill')}
            value={skill?.name ?? ''} disabled={!options.length} onChange={event => {
              const next = options.find(item => item.name === event.target.value);
              if (next) selectScope(next.name, next.activeVersion, false);
            }}>
            {!skill && <option value="">{t(options.length ? 'evaluation.skillEvaluation.selectSkill' : result ? 'evaluation.skillEvaluation.noSkills' : 'common.loading')}</option>}
            {options.map(item => <option key={item.name}>{item.name}</option>)}
          </select>
          <ChevronDown size={12} aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2 text-foreground-muted" />
        </div>
        <div className="relative max-w-[180px]">
          <select className={'min-w-[78px] ' + scopeSelectClass} aria-label={t('evaluation.skillEvaluation.switchVersion')}
            value={selectedVersion ?? ''} disabled={!skill} onChange={event => {
              if (skill) selectScope(skill.name, Number(event.target.value), staticOpen);
            }}>
            {!versions.length && <option value="">—</option>}
            {versions.map(value => <option key={value} value={value}>
              {'v' + value + (value === skill?.activeVersion ? t('evaluation.skillEvaluation.activeVersionSuffix') : '')}
            </option>)}
          </select>
          <ChevronDown size={12} aria-hidden="true" className="pointer-events-none absolute right-2.5 top-2 text-foreground-muted" />
        </div>
        {cursor && <Button variant="outline" size="sm" className="h-7" onClick={() => setCursor(undefined)}>{t('evaluation.skillEvaluation.backToFirstPage')}</Button>}
        {result?.data?.nextCursor && <Button variant="outline" size="sm" className="h-7" onClick={() => setCursor(result.data?.nextCursor)}>{t('evaluation.skillEvaluation.loadMoreSkills')}</Button>}
      </div>} />
      <SkillEvaluationTabs />
      <PageContainer className="space-y-4">
      <InsightReadState state={fetchNamed ? named : result} loading={t('evaluation.skillEvaluation.loadingSkills')} />
      {fetchNamed && named?.error !== undefined &&
        <Button variant="outline" size="sm" className="self-start" asChild>
          <Link href="/skill-workbench">{t('optimization.skillGenerator.backToWorkbench')}</Link>
        </Button>}
      {result?.data && !name && !skill && <p className="text-sm text-foreground-muted">{t('evaluation.skillEvaluation.noSkillsAvailableForEvaluation')}</p>}
      {skill && selectedVersion !== undefined && (
        <>
          {staticOpen ? (
            <StaticEvaluationPanel key={JSON.stringify([skill.name, selectedVersion])} projectId={projectId} name={skill.name} version={selectedVersion} />
          ) : <>
          <SkillEvaluationOverview key={JSON.stringify([skill.name, selectedVersion])} projectId={projectId} skill={skill.name}
            version={selectedVersion} onStatic={() => selectScope(skill.name, selectedVersion, true)} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild><Link href={'/diagnosis/debug?' + new URLSearchParams({
              skill: skill.name, version: String(selectedVersion),
            })}>{t('evaluation.skillEvaluation.debugThisVersion')}</Link></Button>
            <Button variant="outline" size="sm" asChild><Link href="/skill-eval/batch">{t('evaluation.skillEvaluation.batchEvaluation')}</Link></Button>
          </div>
          <div className="mb-4"><SkillEvaluationDiagnosis key={JSON.stringify([skill.name, selectedVersion])}
            projectId={projectId} name={skill.name} version={selectedVersion} /></div>
          <BackgroundEvaluationTasks key={JSON.stringify([skill.name, selectedVersion])}
            projectId={projectId} skill={skill.name} version={selectedVersion} />
          </>}
        </>
      )}
      </PageContainer>
    </>
  );
}

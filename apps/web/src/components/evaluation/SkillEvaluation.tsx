'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SkillEvaluationDiagnosis } from '@/components/diagnosis/SkillEvaluationDiagnosis';
import { WorkspaceTopBar } from '@/components/shell/WorkspaceShell';
import { SkillEvaluationOverview } from './SkillEvaluationOverview';
import { SkillEvaluationTabs } from './SkillEvaluationTabs';
import { PageContainer } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import { selectSkillForEvaluation, skillEvaluationHref } from '@/lib/skill-evaluation-navigation';
import { createSpecializedEvaluationApi, type StaticEvaluation } from '@/lib/api/specialized-evaluation';
import { BackgroundEvaluationTasks } from './BackgroundEvaluationTasks';
import { InsightReadState, insightSelectClass, useInsightRead } from './InsightReadState';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createSpecializedEvaluationApi();
const skillsApi = createSkillLibraryClient();
const evaluationStatus = (t: Translate): Record<string, string> => ({ pending: t('evaluation.skillEvaluation.pendingEvaluation'), running: t('evaluation.skillEvaluation.evaluating'), done: t('evaluation.skillEvaluation.completed'), completed: t('evaluation.skillEvaluation.completed'), failed: t('evaluation.skillEvaluation.failed') });
const staticCriteria = [
  { key: 'purpose', covered: false },
  { key: 'structure', covered: true },
  { key: 'instruction', covered: false },
  { key: 'consistency', covered: false },
  { key: 'security', covered: true },
  { key: 'robustness', covered: false },
] as const;

function StaticResult({ row }: { row: StaticEvaluation }) {
  const { t, localeTag } = useI18n();
  const { high, medium, low } = row.severityHistogram;
  return (
    <div className="space-y-1 text-sm">
      <p>{new Date(row.ranAt).toLocaleString(localeTag)} · {evaluationStatus(t)[row.status] ?? row.status}{row.generator && ' · ' + row.generator}</p>
      <p className="text-foreground-muted">{t('evaluation.skillEvaluation.issuesHighMediumLow', { issuesCount: row.issuesCount, high: high, medium: medium, low: low })}</p>
      {row.l2Scores?.scores && <dl className="mt-2 flex flex-wrap gap-4">
        {Object.entries(row.l2Scores.scores).map(([key, value]) => (
          <div key={key}><dt className="text-foreground-muted">{key}</dt><dd>{value}</dd></div>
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
            {t(covered ? 'evaluation.skillStatic.pending' : 'evaluation.skillStatic.unsupported')}
          </span>
        </li>)}
      </ul>
    </section>
  </>;
}

function StaticEvaluationPanel({ projectId, name, version }: { projectId: string; name: string; version: number }) {
  const { t } = useI18n();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<{ error: unknown }>();
  const [running, setRunning] = useState(false);
  const request = useRef<AbortController>(undefined);
  const idempotencyKey = useRef<string>(undefined);
  useEffect(() => () => request.current?.abort(), []);

  const read = useCallback((signal: AbortSignal) => api.staticSummary(projectId, name, version, signal), [projectId, name, version, refresh]);
  const result = useInsightRead(read);
  async function run() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setRunning(true);
    try {
      idempotencyKey.current ??= crypto.randomUUID();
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
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
        <div>
          <h2 className="font-semibold">{t('evaluation.skillEvaluation.staticComplianceEvaluation')}</h2>
          <p className="mt-1 text-sm text-foreground-muted">{t('evaluation.skillStatic.subtitle', { name, version })}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {result?.error !== undefined && <Button type="button" variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>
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
          {result.data.latest
            ? <div className="rounded-md border border-border p-4"><StaticResult row={result.data.latest} /></div>
            : <StaticEvaluationEmpty running={running} onScan={() => void run()} />}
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

export function SkillEvaluation({ projectId, initialSkill, initialVersion, initialStatic }: { projectId: string; initialSkill?: string; initialVersion?: number; initialStatic?: boolean }) {
  const { t } = useI18n();
  const router = useRouter();
  const [staticOpen, setStaticOpen] = useState(Boolean(initialStatic));
  const [name, setName] = useState(initialSkill ?? '');
  const [version, setVersion] = useState(initialVersion);
  const [cursor, setCursor] = useState<string>();
  useEffect(() => {
    setName(initialSkill ?? '');
    setVersion(initialVersion);
    setStaticOpen(Boolean(initialStatic));
  }, [initialSkill, initialVersion, initialStatic]);
  const read = useCallback((signal: AbortSignal) => skillsApi.listSkills(projectId, signal, cursor), [projectId, cursor]);
  const result = useInsightRead(read);
  const items = result?.data?.items ?? [];
  const fetchNamed = Boolean(name && !items.some(item => item.name === name));
  const readNamed = useCallback((signal: AbortSignal) => skillsApi.getSkill(projectId, name, signal), [projectId, name]);
  const named = useInsightRead(readNamed, fetchNamed);
  const skill = selectSkillForEvaluation(items, name, named?.data);
  const selectedVersion = skill?.versions.find(item => item.version === version)?.version ?? skill?.activeVersion;
  const options = skill && !items.some(item => item.name === skill.name) ? [skill, ...items] : items;

  function selectScope(nextName: string, nextVersion: number | undefined, nextStatic = staticOpen) {
    setName(nextName);
    setVersion(nextVersion);
    setStaticOpen(nextStatic);
    router.replace(skillEvaluationHref(nextName, nextVersion, nextStatic), { scroll: false });
  }

  return (
    <>
      <WorkspaceTopBar title={t('evaluation.skillEvaluation.skillEvaluation')} />
      <SkillEvaluationTabs />
      <PageContainer className="space-y-4">
      <InsightReadState state={fetchNamed ? named : result} loading={t('evaluation.skillEvaluation.loadingSkills')} />
      {fetchNamed && named?.error !== undefined &&
        <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => selectScope('', undefined, false)}>
          {t('evaluation.skillOverview.back')}
        </Button>}
      {result?.data && !name && !skill && <p className="text-sm text-foreground-muted">{t('evaluation.skillEvaluation.noSkillsAvailableForEvaluation')}</p>}
      {skill && selectedVersion !== undefined && (
        <>
          <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card px-4 py-3">
            <label className="grid gap-1 text-sm">Skill
              <select className={insightSelectClass} value={skill.name} onChange={event => {
                const next = options.find(item => item.name === event.target.value);
                if (next) selectScope(next.name, next.activeVersion);
              }}>
                {options.map(item => <option key={item.name}>{item.name}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm">{t('common.version')}
              <select className={insightSelectClass} value={selectedVersion} onChange={event => selectScope(skill.name, Number(event.target.value))}>
                {Array.from(new Set([skill.activeVersion, ...skill.versions.map(item => item.version)])).sort((a, b) => b - a)
                  .map(value => <option key={value} value={value}>v{value}</option>)}
              </select>
            </label>
            {cursor && <Button variant="outline" size="sm" onClick={() => setCursor(undefined)}>{t('evaluation.skillEvaluation.backToFirstPage')}</Button>}
            {result?.data?.nextCursor && <Button variant="outline" size="sm" onClick={() => {
              setCursor(result.data?.nextCursor);
              selectScope('', undefined);
            }}>{t('evaluation.skillEvaluation.loadMoreSkills')}</Button>}
          </div>
          {staticOpen ? <>
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => selectScope(skill.name, selectedVersion, false)}>
              {t('evaluation.skillOverview.back')}
            </Button>
            <StaticEvaluationPanel key={JSON.stringify([skill.name, selectedVersion])} projectId={projectId} name={skill.name} version={selectedVersion} />
          </> : <>
          <SkillEvaluationOverview key={JSON.stringify([skill.name, selectedVersion])} projectId={projectId} skill={skill.name}
            version={selectedVersion} onStatic={() => selectScope(skill.name, selectedVersion, true)} />
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild><Link href={'/diagnosis-runs/debug?' + new URLSearchParams({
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

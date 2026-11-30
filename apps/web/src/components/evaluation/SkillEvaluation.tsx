'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SkillEvaluationDiagnosis } from '@/components/diagnosis/SkillEvaluationDiagnosis';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { createOptimizationClient } from '@/lib/api/optimization';
import { createSpecializedEvaluationApi, type StaticEvaluation } from '@/lib/api/specialized-evaluation';
import { BackgroundEvaluationTasks } from './BackgroundEvaluationTasks';
import { InsightReadState, insightSelectClass, useInsightRead } from './InsightReadState';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createSpecializedEvaluationApi();
const skillsApi = createOptimizationClient();
const evaluationStatus = (t: Translate): Record<string, string> => ({ pending: t('evaluation.skillEvaluation.pendingEvaluation'), running: t('evaluation.skillEvaluation.evaluating'), done: t('evaluation.skillEvaluation.completed'), completed: t('evaluation.skillEvaluation.completed'), failed: t('evaluation.skillEvaluation.failed') });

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
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-semibold">{t('evaluation.skillEvaluation.staticComplianceEvaluation')}</h2>
        <Button variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>{t('evaluation.skillEvaluation.refresh')}</Button>
        <Button size="sm" disabled={running || !result?.data} onClick={() => void run()}>{running ? t('evaluation.skillEvaluation.evaluating2') : t('evaluation.skillEvaluation.startStaticEvaluation')}</Button>
      </div>
      {error && <InsightReadState state={error} loading="" />}
      <InsightReadState state={result} loading={t('evaluation.skillEvaluation.loadingStaticEvaluations')} />
      {result?.data && (
        <>
          {result.data.latest
            ? <div className="rounded-md border border-border p-4"><StaticResult row={result.data.latest} /></div>
            : <p className="text-sm text-foreground-muted">{t('evaluation.skillEvaluation.thisVersionHasNoStaticEvaluation')}</p>}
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

export function SkillEvaluation({ projectId, initialSkill, initialVersion }: { projectId: string; initialSkill?: string; initialVersion?: number }) {
  const { t } = useI18n();
  const [name, setName] = useState(initialSkill ?? '');
  const [version, setVersion] = useState(initialVersion);
  const [cursor, setCursor] = useState<string>();
  const read = useCallback((signal: AbortSignal) => skillsApi.listSkills(projectId, signal, cursor), [projectId, cursor]);
  const result = useInsightRead(read);
  const items = result?.data?.items ?? [];
  const skill = items.find(item => item.name === name) ?? items[0];
  const selectedVersion = skill?.versions.find(item => item.version === version)?.version ?? skill?.activeVersion;

  return (
    <>
      <PageHeader title={t('evaluation.skillEvaluation.skillEvaluation')} actions={<>
        <Button variant="outline" size="sm" asChild><Link href="/skill-eval/trajectory">{t('evaluation.skillEvaluation.trajectoryEvaluation')}</Link></Button>
        <Button variant="outline" size="sm" asChild><Link href="/skill-eval/grayscale">{t('evaluation.skillEvaluation.aBEvaluation')}</Link></Button>
        <Button variant="outline" size="sm" asChild><Link href="/skill-eval/batch">{t('evaluation.skillEvaluation.batchEvaluation')}</Link></Button>
      </>} />
      <InsightReadState state={result} loading={t('evaluation.skillEvaluation.loadingSkills')} />
      {result?.data && !skill && <p className="text-sm text-foreground-muted">{t('evaluation.skillEvaluation.noSkillsAvailableForEvaluation')}</p>}
      {skill && selectedVersion !== undefined && (
        <>
          <div className="mb-5 flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-sm">Skill
              <select className={insightSelectClass} value={skill.name} onChange={event => { setName(event.target.value); setVersion(undefined); }}>
                {items.map(item => <option key={item.name}>{item.name}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm">{t('common.version')}
              <select className={insightSelectClass} value={selectedVersion} onChange={event => setVersion(Number(event.target.value))}>
                {Array.from(new Set([skill.activeVersion, ...skill.versions.map(item => item.version)])).sort((a, b) => b - a)
                  .map(value => <option key={value} value={value}>v{value}</option>)}
              </select>
            </label>
            <Button variant="outline" size="sm" asChild>
              <Link href={'/skill-eval/trigger/' + encodeURIComponent(skill.name) + '?version=' + selectedVersion}>{t('evaluation.skillEvaluation.triggerEvaluation')}</Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href={'/skill-eval/trajectory?' + new URLSearchParams({ skill: skill.name, version: String(selectedVersion) })}>{t('evaluation.skillEvaluation.evaluateTracesForThisVersion')}</Link>
            </Button>
            {cursor && <Button variant="outline" size="sm" onClick={() => setCursor(undefined)}>{t('evaluation.skillEvaluation.backToFirstPage')}</Button>}
            {result?.data?.nextCursor && <Button variant="outline" size="sm" onClick={() => {
              setCursor(result.data?.nextCursor);
              setName('');
              setVersion(undefined);
            }}>{t('evaluation.skillEvaluation.loadMoreSkills')}</Button>}
          </div>
          <div className="mb-4 flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild><Link href={'/diagnosis-runs/debug?' + new URLSearchParams({
              skill: skill.name, version: String(selectedVersion),
            })}>{t('evaluation.skillEvaluation.debugThisVersion')}</Link></Button>
          </div>
          <div className="mb-4"><SkillEvaluationDiagnosis key={JSON.stringify([skill.name, selectedVersion])}
            projectId={projectId} name={skill.name} version={selectedVersion} /></div>
          <BackgroundEvaluationTasks key={JSON.stringify([skill.name, selectedVersion])}
            projectId={projectId} skill={skill.name} version={selectedVersion} />
          <StaticEvaluationPanel key={JSON.stringify([skill.name, selectedVersion])} projectId={projectId} name={skill.name} version={selectedVersion} />
        </>
      )}
    </>
  );
}

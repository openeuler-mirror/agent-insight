'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { InsightReadState, insightSelectClass, useInsightRead } from '@/components/evaluation/InsightReadState';
import { useEvaluationMutation } from '@/components/evaluation/useEvaluationMutation';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { createDebugWorkbenchApi, type DebugDraft, type DebugHistoryDraft, type DebugJob, type DebugOutput } from '@/lib/api/debug-workbench';
import { createOptimizationClient } from '@/lib/api/optimization';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createDebugWorkbenchApi();
const skills = createOptimizationClient();
type Side = 'a' | 'b';
type Attempt = { draft: DebugDraft; versionA: number | null; versionB: number | null; requested: Side[]; ids: Partial<Record<Side, string>> };
const sides: Side[] = ['a', 'b'];
const labels = (translate: Translate) => ({ a: translate('diagnosis.debug-workbench.baseline'), b: translate('diagnosis.debug-workbench.candidates') });

function Output({ data }: { data: DebugOutput }) {
  const { t: translate } = useI18n();
  return <div className="space-y-2 text-sm">
    <p className="whitespace-pre-wrap break-words">{data.output || translate('diagnosis.debug-workbench.the-agent-returned-no-text')}</p>
    <p className="text-foreground-muted">
      {data.timeCost ?? '—'} · {data.tokenUsage ?? '—'} Token{data.sessionId && translate('diagnosis.debug-workbench.session') + data.sessionId}
    </p>
    {data.traceId && <Link className="text-primary hover:underline" href={'/trace/' + encodeURIComponent(data.traceId)}>{translate('diagnosis.debug-workbench.view-trace')}</Link>}
  </div>;
}

function Job({ id, job }: { id: string; job: DebugJob }) {
  const { t: translate } = useI18n();
  return <div className="space-y-2 text-sm">
    <p className="break-all text-xs text-foreground-muted">{translate('diagnosis.debug-workbench.job')}{" "}{id}</p>
    {job.status === 'completed' && <Output data={job} />}
    {job.status === 'failed' && <p role="alert" className="text-error">{job.error.message} · {job.error.code} · {job.error.error_id}</p>}
    {(job.status === 'queued' || job.status === 'running') && <p role="status">{job.status === 'queued' ? translate('diagnosis.debug-workbench.queued') : translate('diagnosis.debug-workbench.running')}</p>}
  </div>;
}

export function DebugWorkbench({ projectId, initialSkill, initialVersion }: {
  projectId: string; initialSkill?: string; initialVersion?: number;
}) {
  const { t: translate, localeTag } = useI18n();
  const mutation = useEvaluationMutation();
  const historyMutation = useEvaluationMutation();
  const [query, setQuery] = useState('');
  const [skillName, setSkillName] = useState(initialSkill ?? '');
  const [mode, setMode] = useState<DebugDraft['mode']>('batch');
  const [versionA, setVersionA] = useState<number | null>(null);
  const [versionB, setVersionB] = useState<number | null>(initialVersion ?? null);
  const [attempt, setAttempt] = useState<Attempt>();
  const [poll, setPoll] = useState(0);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [cursor, setCursor] = useState<string>();
  const [skillCursor, setSkillCursor] = useState<string>();
  const [notice, setNotice] = useState('');
  const skillCatalog = useCallback((signal: AbortSignal) => skills.listSkills(projectId, signal, skillCursor), [projectId, skillCursor]);
  const catalog = useInsightRead(skillCatalog);
  const skill = catalog?.data?.items.find(item => item.name === skillName);
  const versions = skill ? [...new Set([skill.activeVersion, ...skill.versions.map(item => item.version)])].sort((a, b) => b - a) : [];
  const selectable = (version: number | null) => version == null || versions.includes(version);
  const canStart = Boolean(query.trim()) && (!skillName || Boolean(skill && selectable(versionA) && selectable(versionB)));
  const readJobs = useCallback(async (signal: AbortSignal) => {
    const records = await Promise.all(sides.flatMap(side => {
      const id = attempt?.ids[side];
      return id ? [api.job(projectId, id, signal).then(job => ({ side, id, job }))] : [];
    }));
    return records;
  }, [attempt, projectId, poll]);
  const jobs = useInsightRead(readJobs, Boolean(attempt && Object.keys(attempt.ids).length));
  const readHistory = useCallback((signal: AbortSignal) => api.history(projectId, skillName || undefined, cursor, signal),
  [projectId, skillName, cursor, historyRefresh]);
  const history = useInsightRead(readHistory);

  useEffect(() => {
    if (!jobs?.data?.some(record => record.job.status === 'queued' || record.job.status === 'running')) return;
    const timer = window.setTimeout(() => setPoll(value => value + 1), 2200);
    return () => window.clearTimeout(timer);
  }, [jobs?.data]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canStart) return;
    setNotice('');
    const draft: DebugDraft = { query: query.trim(), mode };
    const baseline = mode === 'grayscale' ? versionA : null;
    const candidate = skillName ? versionB ?? skill?.activeVersion ?? null : null;
    const requested: Side[] = mode === 'grayscale' ? sides : ['b'];
    const action = JSON.stringify([draft, skillName, baseline, candidate]);
    void mutation.run(action, async (signal, key) => {
      const ids: Attempt['ids'] = {};
      for (const side of requested) {
        const version = side === 'a' ? baseline : candidate;
        const request: DebugDraft = { ...draft };
        if (skillName && version != null) {
          request.skillName = skillName;
          request.skillVersion = version;
        } else if (mode === 'grayscale' && skillName) {
          request.tagSkill = skillName;
        }
        ids[side] = await api.start(projectId, request, key + '-' + side, signal);
        if (signal.aborted) return;
        setAttempt({ draft: { ...draft, skillName: skillName || undefined }, versionA: baseline, versionB: candidate, requested, ids: { ...ids } });
      }
    });
  }

  function save() {
    if (!attempt || !jobs?.data || jobs.data.length !== attempt.requested.length) return;
    const results = jobs.data.flatMap(({ side, id, job }) => {
      if (job.status !== 'completed') return [];
      const { status, ...output } = job;
      return [{ side, jobId: id, ...output }];
    });
    if (results.length !== attempt.requested.length) return;
    const draft: DebugHistoryDraft = { query: attempt.draft.query, skillName: attempt.draft.skillName,
      versionA: attempt.versionA, versionB: attempt.versionB, results };
    void historyMutation.run(JSON.stringify(results.map(row => row.jobId)), async (signal, key) => {
      await api.saveHistory(projectId, draft, key, signal);
      if (!signal.aborted) { setNotice(translate('diagnosis.debug-workbench.the-debug-comparison-was-saved')); setCursor(undefined); setHistoryRefresh(value => value + 1); }
    });
  }

  const showVersions = (value: number | null, change: (version: number | null) => void, baseline = false) =>
    <select className={insightSelectClass} value={value ?? ''} onChange={event => change(event.target.value === '' ? null : Number(event.target.value))}>
      <option value="">{baseline ? translate('diagnosis.debug-workbench.do-not-load-a-skill') : translate('diagnosis.debug-workbench.use-current-version')}</option>
      {versions.map(version => <option key={version} value={version}>v{version}</option>)}
    </select>;

  return <div className="space-y-4">
    <div className="flex flex-wrap gap-3 text-sm">
      <Link className="text-primary hover:underline" href="/fault">{translate('diagnosis.debug-workbench.back-to-execution-diagnosis')}</Link>
      <Link className="text-primary hover:underline" href="/skill-eval">{translate('diagnosis.debug-workbench.back-to-skill-evaluation')}</Link>
    </div>
    <PageHeader title={translate('diagnosis.debug-workbench.agent-debug-runs')} actions={<Button size="sm" variant="outline" asChild>
      <Link href="/diagnosis-runs/agent-runtime">{translate('diagnosis.debug-workbench.run-a-platform-agent')}</Link>
    </Button>} />
    <form className="space-y-3 rounded-md border border-border p-4" onSubmit={submit}>
      <label className="grid gap-1 text-sm">{translate('diagnosis.debug-workbench.debug-input')}<textarea className="min-h-24 rounded-md border border-border bg-background p-2"
        value={query} onChange={event => setQuery(event.target.value)} maxLength={20000} required /></label>
      <div className="flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">{translate('diagnosis.debug-workbench.execution-mode')}<select className={insightSelectClass} value={mode} onChange={event =>
          setMode(event.target.value === 'grayscale' ? 'grayscale' : 'batch')}>
          <option value="batch">{translate('diagnosis.debug-workbench.single-run')}</option><option value="grayscale">{translate('diagnosis.debug-workbench.a-b-comparison')}</option>
        </select></label>
        <label className="grid gap-1 text-sm">Skill<select className={insightSelectClass} value={skillName} onChange={event => {
          setSkillName(event.target.value); setVersionA(null); setVersionB(null); setCursor(undefined);
        }}>
          <option value="">{translate('diagnosis.debug-workbench.no-skill')}</option>
          {!!skillName && !skill && <option value={skillName}>{skillName}</option>}
          {catalog?.data?.items.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select></label>
        {skillCursor && <Button size="sm" variant="outline" type="button" onClick={() => setSkillCursor(undefined)}>{translate('diagnosis.debug-workbench.first-page-of-skills')}</Button>}
        {catalog?.data?.nextCursor && <Button size="sm" variant="outline" type="button"
          onClick={() => setSkillCursor(catalog.data?.nextCursor)}>{translate('diagnosis.debug-workbench.more-skill')}</Button>}
        {mode === 'grayscale' && skill && <label className="grid gap-1 text-sm">{translate('diagnosis.debug-workbench.baseline-version')}{showVersions(versionA, setVersionA, true)}</label>}
        {skill && <label className="grid gap-1 text-sm">{mode === 'grayscale' ? translate('diagnosis.debug-workbench.candidate-version') : translate('diagnosis.debug-workbench.debug-version')}{showVersions(versionB, setVersionB)}</label>}
        <Button size="sm" type="submit" disabled={!canStart || mutation.busy || (mode === 'grayscale' && !skillName)}>
          {mutation.busy ? translate('diagnosis.debug-workbench.submitting') : translate('diagnosis.debug-workbench.run')}
        </Button>
      </div>
      <InsightReadState state={catalog} loading={translate('diagnosis.debug-workbench.reading-skill')} />
      {mutation.error && <p role="alert" className="text-sm text-error">{mutation.error}</p>}
    </form>
    {attempt && <section className="space-y-3 rounded-md border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-medium">{translate('diagnosis.debug-workbench.execution-results')}</h2>
        <Button type="button" size="sm" variant="outline" onClick={() => setPoll(value => value + 1)}>{translate('diagnosis.debug-workbench.refresh-results')}</Button>
        <Button type="button" size="sm" disabled={historyMutation.busy || !jobs?.data || jobs.data.length !== attempt.requested.length
          || jobs.data.some(record => record.job.status !== 'completed')} onClick={save}>{translate('diagnosis.debug-workbench.save-record')}</Button>
      </div>
      <InsightReadState state={jobs} loading={translate('diagnosis.debug-workbench.reading-progress')} />
      <div className="grid gap-3 sm:grid-cols-2">{jobs?.data?.map(({ side, id, job }) => <div key={id} className="space-y-2 rounded border border-border p-3">
        <h3 className="font-medium">{attempt.draft.mode === 'grayscale' ? labels(translate)[side] : translate('diagnosis.debug-workbench.debug-output')}</h3><Job id={id} job={job} />
      </div>)}</div>
    </section>}
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-medium">{translate('diagnosis.debug-workbench.debug-history')}</h2>
        <Button type="button" size="sm" variant="outline" onClick={() => setHistoryRefresh(value => value + 1)}>{translate('diagnosis.debug-workbench.refresh-record')}</Button>
      </div>
      <InsightReadState state={history} loading={translate('diagnosis.debug-workbench.reading-debugging-records')} />
      {notice && <p role="status" className="text-sm">{notice}</p>}
      {historyMutation.error && <p role="alert" className="text-sm text-error">{historyMutation.error}</p>}
      {history?.data?.items.length === 0 && <p className="text-sm text-foreground-muted">{translate('diagnosis.debug-workbench.no-saved-debug-records-yet')}</p>}
      <ul className="space-y-2">{history?.data?.items.map(item => <li key={item.id} className="rounded-md border border-border p-3">
        <details className="space-y-2"><summary className="cursor-pointer break-words text-sm font-medium">
          {item.query} · {item.skillName ?? translate('diagnosis.debug-workbench.no-skill')} · {new Date(item.createdAt).toLocaleString(localeTag)}
        </summary>
          <p className="text-sm text-foreground-muted">{translate('diagnosis.debug-workbench.baseline')}{" "}{item.versionA == null ? translate('diagnosis.debug-workbench.no-skill') : 'v' + item.versionA}{" "}{translate('diagnosis.debug-workbench.candidate')}{" "}{item.versionB == null ? translate('diagnosis.debug-workbench.no-skill') : 'v' + item.versionB}</p>
          {item.results.map((result, index) => <div key={result.jobId + ':' + index} className="space-y-1 rounded border border-border p-2">
            <h3 className="text-sm font-medium">{labels(translate)[result.side]}</h3><Output data={result} />
          </div>)}
          <Button type="button" size="sm" variant="outline" disabled={historyMutation.busy} onClick={() => {
            if (!window.confirm(translate('diagnosis.debug-workbench.remove-this-debugging-record'))) return;
            void historyMutation.run('delete:' + item.id, async signal => {
              await api.deleteHistory(projectId, item.id, signal);
              if (!signal.aborted) { setNotice(translate('diagnosis.debug-workbench.debug-record-deleted')); setHistoryRefresh(value => value + 1); }
            });
          }}>{translate('diagnosis.debug-workbench.delete-record')}</Button>
        </details>
      </li>)}</ul>
      <div className="flex gap-2">
        {cursor && <Button type="button" size="sm" variant="outline" onClick={() => setCursor(undefined)}>{translate('diagnosis.debug-workbench.first-page-of-records')}</Button>}
        {history?.data?.nextCursor && <Button type="button" size="sm" variant="outline"
          onClick={() => setCursor(history.data?.nextCursor)}>{translate('diagnosis.debug-workbench.more-records')}</Button>}
      </div>
    </section>
  </div>;
}

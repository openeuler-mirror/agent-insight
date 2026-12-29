'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createModelConfigClient } from '@/lib/api/modules/foundation/model-config/model-config';
import { createSkillLibraryClient } from '@/lib/api/modules/optimization/skill-library';
import { importTriggerJson } from '@/lib/api/modules/evaluation/trigger-set-import';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { createSpecializedEvaluationApi, type TriggerRun, type TriggerSet } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { formatMetric, InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';

import { TriggerSetEditor } from './TriggerSetEditor';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createSpecializedEvaluationApi();
const models = createModelConfigClient();
const skillLibrary = createSkillLibraryClient();
const setStatus = (t: Translate) => ({ ready: t('evaluation.triggerEvaluation.ready'), failed: t('evaluation.triggerEvaluation.draftingFailed'), drafting: t('evaluation.triggerEvaluation.drafting') });
const runStatus = (t: Translate) => ({ done: t('evaluation.triggerEvaluation.completed'), running: t('evaluation.triggerEvaluation.running'), failed: t('evaluation.triggerEvaluation.failed'), cancelled: t('evaluation.triggerEvaluation.canceled') });
const percent = (ratio: number | null, localeTag = 'zh-CN') => ratio === null ? '—' : formatMetric(ratio * 100, '%', localeTag);

const sectionClass = 'mb-3 rounded-lg border border-border bg-card';
const sectionSummaryClass = 'cursor-pointer px-4 py-3 text-sm font-semibold';
const sectionBodyClass = 'space-y-3 border-t border-border p-4';

function TriggerHistory({ runs, selectedId, onSelect }: {
  runs: TriggerRun[]; selectedId?: string; onSelect: (id: string) => void;
}) {
  const { t, localeTag } = useI18n();
  if (!runs.length) return <p className="text-sm text-foreground-muted">{t('evaluation.triggerEvaluation.noTriggerEvaluationsYet')}</p>;
  return (
    <ul className="space-y-2">
      {runs.map(run => (
        <li key={run.id}>
          <button type="button" aria-pressed={run.id === selectedId} onClick={() => onSelect(run.id)}
            className="w-full rounded-md border border-border p-3 text-left text-sm hover:bg-background-secondary aria-pressed:border-primary aria-pressed:bg-primary-subtle">
            <span className="font-medium">{new Date(run.createdAt).toLocaleString(localeTag)} · v{run.skillVersion} · {runStatus(t)[run.status]}</span>
            {run.status === 'done' && <span className="mt-1 block text-foreground-muted">{triggerRates(t, run, localeTag)}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}

function triggerRates(t: Translate, run: TriggerRun, localeTag: string) {
  return t('evaluation.triggerEvaluation.passRateTruePositiveRateFalse', {
    value1: percent(run.passRate, localeTag), value2: percent(run.truePositiveRate, localeTag), value3: percent(run.falsePositiveRate, localeTag),
  });
}

function TriggerFailure({ run }: { run: TriggerRun }) {
  const { t } = useI18n();
  return <p role="alert" className="break-words text-sm text-error">
    {run.error ? errorMessage(new ApiRequestError(500, run.error)) :
      t('evaluation.triggerEvaluation.triggerEvaluationFailed', { value1: run.errorCode ?? 'TRIGGER_EVALUATION_FAILED' }) +
      (run.errorId ? t('evaluation.triggerEvaluation.errorId') + run.errorId : '')}
  </p>;
}

function TriggerResult({ run }: { run: TriggerRun }) {
  const { t, localeTag } = useI18n();
  const expectedGroups = [true, false] as const;
  return <div className="space-y-3 text-sm">
    <p className="font-medium">{new Date(run.createdAt).toLocaleString(localeTag)} · v{run.skillVersion} · {runStatus(t)[run.status]}</p>
    {run.status === 'done' && <p className="text-foreground-muted">{triggerRates(t, run, localeTag)}</p>}
    {run.status === 'failed' && <TriggerFailure run={run} />}
    {expectedGroups.map(shouldTrigger => {
      const cases = run.results.filter(result => result.shouldTrigger === shouldTrigger);
      if (!cases.length) return null;
      return <div key={String(shouldTrigger)} className="rounded-md border border-border">
        <h3 className="border-b border-border bg-background-secondary px-3 py-2 font-medium">
          {t(shouldTrigger ? 'evaluation.triggerEvaluation.shouldTrigger' : 'evaluation.triggerEvaluation.shouldNotTrigger')}
        </h3>
        <ul className="divide-y divide-border">
          {cases.map(result => <li key={result.itemId} className="break-words px-3 py-2">
            {t('evaluation.triggerEvaluation.ofTriggered', {
              query: result.query, value2: result.pass ? t('evaluation.triggerEvaluation.passed') : t('evaluation.triggerEvaluation.failed2'),
              value3: t(shouldTrigger ? 'evaluation.triggerEvaluation.expectedToTrigger' : 'evaluation.triggerEvaluation.expectedNotToTrigger'),
              runsTriggered: result.runsTriggered, runsTotal: result.runsTotal,
            })}
          </li>)}
        </ul>
      </div>;
    })}
  </div>;
}

export function TriggerEvaluation({ projectId, skillName, initialVersion }: { projectId: string; skillName: string; initialVersion?: number }) {
  const { t } = useI18n();
  const router = useRouter();
  const [selectedVersion, setSelectedVersion] = useState(initialVersion);
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const [resultOpen, setResultOpen] = useState(true);
  const [refreshSkill, setRefreshSkill] = useState(0);
  const [setId, setSetId] = useState('');
  const [refreshSets, setRefreshSets] = useState(0);
  const [refreshRuns, setRefreshRuns] = useState(0);
  const [editor, setEditor] = useState<{ original: TriggerSet | null }>();
  const [modelId, setModelId] = useState('');
  const [notice, setNotice] = useState('');
  const assets = useEvaluationMutation();
  const runs = useEvaluationMutation();

  const readSkillNames = useCallback(async (signal: AbortSignal) =>
    (await skillLibrary.listCatalog(projectId, signal)).map(item => item.name), [projectId, refreshSkill]);
  const skillNames = useInsightRead(readSkillNames);
  const readSkill = useCallback((signal: AbortSignal) => skillLibrary.getSkill(projectId, skillName, signal), [projectId, skillName, refreshSkill]);
  const skill = useInsightRead(readSkill);
  const availableVersions = (skill?.data?.versions ?? []).map(item => item.version).filter(item => item > 0).sort((a, b) => b - a);
  const activeVersion = skill?.data?.activeVersion;
  const version = selectedVersion !== undefined && availableVersions.includes(selectedVersion) ? selectedVersion
    : activeVersion !== undefined && availableVersions.includes(activeVersion) ? activeVersion : availableVersions[0];
  const readSets = useCallback((signal: AbortSignal) => api.triggerSets(projectId, skillName, setId || undefined, signal),
    [projectId, skillName, setId, refreshSets]);
  const sets = useInsightRead(readSets);
  const readRuns = useCallback((signal: AbortSignal) => api.triggerRuns(projectId, skillName, version, signal),
    [projectId, skillName, version, refreshRuns]);
  const runHistory = useInsightRead(readRuns, Boolean(skill?.data));
  const readModels = useCallback((signal: AbortSignal) => models.getSettings(projectId, signal), [projectId]);
  const modelSettings = useInsightRead(readModels);
  const activeRun = runHistory?.data?.runs.find(run => run.status === 'running');
  const latestRun = runHistory?.data?.runs.find(run => run.status === 'done');
  const displayedRun = runHistory?.data?.runs.find(run => run.id === selectedRunId) ?? latestRun;
  const mostRecentRun = runHistory?.data?.runs[0];
  const versions = sets?.data?.versions ?? [];
  const drafting = versions.find(set => set.status === 'drafting');
  const failedDraft = versions.find(set => set.status === 'failed');
  const latest = versions.filter(set => set.status === 'ready').sort((a, b) => b.version - a.version)[0];
  const activeSet = sets?.data?.set;
  const canEdit = Boolean(sets?.data && !drafting && (!latest || activeSet?.id === latest.id));
  const knownSkills = skillNames?.data ?? [];

  useEffect(() => {
    if (!activeRun) return;
    const timer = setTimeout(() => setRefreshRuns(value => value + 1), 2500);
    return () => clearTimeout(timer);
  }, [activeRun, refreshRuns]);

  useEffect(() => {
    if (!drafting) return;
    const timer = setTimeout(() => setRefreshSets(value => value + 1), 3000);
    return () => clearTimeout(timer);
  }, [drafting, refreshSets]);

  function changeVersion(nextVersion: number) {
    setSelectedVersion(nextVersion);
    setSelectedRunId(undefined);
    const location = new URL(window.location.href);
    location.searchParams.set('version', String(nextVersion));
    window.history.replaceState(null, '', location);
  }

  function finishSet(set?: TriggerSet) {
    setEditor(undefined);
    setSetId('');
    setNotice(set ? t('evaluation.triggerEvaluation.savedDatasetV', { version: set.version }) : t('evaluation.triggerEvaluation.deletedTheTriggerDatasetVersionsFor'));
    setRefreshSets(value => value + 1);
  }

  function start(event: FormEvent<HTMLFormElement>, set: TriggerSet) {
    event.preventDefault();
    if (version === undefined || set.status !== 'ready' || !set.items.length || activeRun) return;
    const form = new FormData(event.currentTarget);
    const options = {
      skillVersion: version,
      triggerSetId: set.id,
      runsPerQuery: Number(form.get('runsPerQuery')),
      triggerThreshold: Number(form.get('triggerThreshold')),
      timeoutMs: Number(form.get('timeoutMs')),
      concurrency: Number(form.get('concurrency')),
      ...(modelId ? { modelConfigId: modelId } : {}),
    };
    void runs.run(JSON.stringify(options), async (signal, key) => {
      try {
        await api.startTrigger(projectId, skillName, options, key, signal);
      } catch (error) {
        if (!(error instanceof ApiRequestError) || error.status !== 409) throw error;
        setNotice(t('evaluation.triggerEvaluation.anEvaluationIsAlreadyRunningCheck'));
      }
      if (!signal.aborted) setRefreshRuns(value => value + 1);
    });
  }

  return (
    <>
      <Link href={'/skill-eval?' + new URLSearchParams({ skill: skillName, ...(version !== undefined ? { version: String(version) } : {}) })}
        className="mb-3 self-start text-sm text-primary hover:underline">{t('evaluation.triggerEvaluation.backToSkillEvaluation')}</Link>
      <PageHeader title={t('evaluation.triggerEvaluation.triggerEvaluation')} description={skillName} actions={
        <Button variant="outline" size="sm" onClick={() => {
          setRefreshSkill(value => value + 1);
          setRefreshSets(value => value + 1);
          setRefreshRuns(value => value + 1);
        }}>{t('evaluation.triggerEvaluation.refresh')}</Button>
      } />
      <InsightReadState state={skill} loading={t('evaluation.skillEvaluation.loadingSkills')} />
      {Boolean(skillNames?.error) && <InsightReadState state={skillNames} loading={t('evaluation.skillEvaluation.loadingSkills')} />}
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="grid max-w-full gap-1 text-sm">{t('evaluation.triggerEvaluation.switchSkill')}
          <ChoiceSelect label={t('evaluation.triggerEvaluation.switchSkill')} className="w-full min-w-44" value={skillName}
            disabled={!knownSkills.length || runs.busy || assets.busy}
            onValueChange={next => {
              if (next !== skillName) router.push('/skill-eval/trigger/' + encodeURIComponent(next));
            }}>
            {!knownSkills.includes(skillName) && <option value={skillName}>{skillName}</option>}
            {knownSkills.map(name => <option key={name} value={name}>{name}</option>)}
          </ChoiceSelect>
        </label>
        <label className="grid gap-1 text-sm">{t('evaluation.triggerEvaluation.skillVersion')}
          <ChoiceSelect label={t('evaluation.triggerEvaluation.skillVersion')} className="w-full min-w-28" value={version ?? ''}
            disabled={runs.busy || !availableVersions.length}
            onValueChange={nextValue => changeVersion(Number(nextValue))}>
            {!availableVersions.length && <option value="">{t('evaluation.triggerEvaluation.allVersions')}</option>}
            {availableVersions.map(item => <option key={item} value={item}>
              v{item}{item === activeVersion ? ' · ' + t('skill.versions.current') : ''}
            </option>)}
          </ChoiceSelect>
        </label>
      </div>
      <div className="space-y-2">
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {drafting && <p role="status" className="text-sm">{t('evaluation.triggerEvaluation.draftingDatasetV', { version: drafting.version })}</p>}
        {!drafting && failedDraft && <p role="alert" className="text-sm text-error">{t('evaluation.triggerEvaluation.couldNotDraftDatasetV', { version: failedDraft.version }) + ' · TRIGGER_DRAFT_FAILED'}</p>}
        {(assets.error || runs.error) && <p role="alert" className="break-words text-sm text-error">{assets.error || runs.error}</p>}
        {!activeRun && mostRecentRun?.status === 'failed' && displayedRun?.id !== mostRecentRun.id && <TriggerFailure run={mostRecentRun} />}
        {activeRun && <div className="flex flex-wrap items-center gap-2 text-sm">
          <p role="status">{t('evaluation.triggerEvaluation.evaluationInProgress')}</p>
          <Button size="sm" type="button" variant="outline" disabled={runs.busy} onClick={() => {
            if (!window.confirm(t('evaluation.triggerEvaluation.stopThisEvaluationIncompleteResultsWill'))) return;
            void runs.run('cancel:' + activeRun.id, async signal => {
              await api.cancelTriggerRun(projectId, skillName, activeRun.id, signal);
              if (!signal.aborted) setRefreshRuns(value => value + 1);
            });
          }}>{t('evaluation.triggerEvaluation.stopEvaluation')}</Button>
        </div>}
      </div>
      <details className={sectionClass} data-trigger-section="configuration">
        <summary className={sectionSummaryClass}>{t('evaluation.triggerEvaluation.configurationSection')}</summary>
        <div className={sectionBodyClass}>
          <InsightReadState state={sets} loading={t('evaluation.triggerEvaluation.loadingTriggerDataset')} />
          {!!sets?.data?.versions.length && <label className="grid max-w-sm gap-1 text-sm">{t('evaluation.triggerEvaluation.triggerDatasetVersion')}
            <ChoiceSelect label={t('evaluation.triggerEvaluation.triggerDatasetVersion')} className="w-full" value={setId} disabled={assets.busy || Boolean(editor)}
              onValueChange={setSetId}>
              <option value="">{t('evaluation.triggerEvaluation.currentVersion')}</option>
              {sets.data.versions.map(set => <option key={set.id} value={set.id}>v{set.version} · {setStatus(t)[set.status]}</option>)}
            </ChoiceSelect>
          </label>}
          <label className="grid max-w-sm gap-1 text-sm">{t('evaluation.triggerEvaluation.modelForEvaluationOrDrafting')}
            <ChoiceSelect label={t('evaluation.triggerEvaluation.modelForEvaluationOrDrafting')} className="w-full" value={modelId} disabled={runs.busy || assets.busy}
              onValueChange={setModelId}>
              <option value="">{t('evaluation.triggerEvaluation.currentlyEnabledModel')}</option>
              {modelSettings?.data?.configs.map(model => <option key={model.id} value={model.id}>{model.name} · {model.model ?? model.id}</option>)}
            </ChoiceSelect>
          </label>
          {Boolean(modelSettings?.error) && <InsightReadState state={modelSettings} loading="" />}
          {sets?.data && <div className="flex flex-wrap items-end gap-2 text-sm">
            {canEdit && !editor && <Button size="sm" type="button" variant="outline"
              onClick={() => setEditor({ original: activeSet?.status === 'ready' ? activeSet : null })}>
              {latest ? t('evaluation.triggerEvaluation.editCurrentVersion') : t('evaluation.triggerEvaluation.newDataset')}
            </Button>}
            <Button size="sm" type="button" variant="outline" disabled={Boolean(drafting) || assets.busy || Boolean(editor)}
              onClick={() => {
                const failedHasCases = versions.some(set => set.status === 'failed' && Boolean(set.itemCount));
                const confirm = !versions.length || window.confirm(failedHasCases
                  ? t('evaluation.triggerEvaluation.draftingANewVersionReplacesThe')
                  : t('evaluation.triggerEvaluation.draftANewVersionFromThe'));
                if (!confirm) return;
                void assets.run('draft:' + modelId, async (signal, key) => {
                  try {
                    await api.draftTriggerSet(projectId, skillName, modelId || undefined, key, signal);
                    if (!signal.aborted) setNotice(t('evaluation.triggerEvaluation.draftingRequested'));
                  } catch (error) {
                    if (!(error instanceof ApiRequestError) || error.status !== 409) throw error;
                    if (!signal.aborted) setNotice(t('evaluation.triggerEvaluation.aDraftingTaskIsAlreadyRunning'));
                  }
                  if (!signal.aborted) { setSetId(''); setRefreshSets(value => value + 1); }
                });
              }}>{t('evaluation.triggerEvaluation.draftANewVersionWithAi')}</Button>
            <label className="grid gap-1">{t('evaluation.triggerEvaluation.uploadJsonAsANewVersion')}<Input type="file" accept=".json,application/json" disabled={assets.busy || Boolean(editor)}
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                void assets.run('upload:' + file.name + ':' + file.size + ':' + file.lastModified, async (signal, key) => {
                  const items = importTriggerJson(await file.text());
                  if (signal.aborted) return;
                  const uploaded = await api.uploadTriggerSet(projectId, skillName, items, file.name.slice(0, 200), key, signal);
                  if (!signal.aborted) finishSet(uploaded.set);
                });
              }} /></label>
            {versions.length > 0 && <Button size="sm" type="button" variant="outline" disabled={assets.busy || Boolean(editor) || Boolean(drafting) || Boolean(activeRun)}
              onClick={() => {
                if (!window.confirm(t('evaluation.triggerEvaluation.deleteAllTriggerDatasetVersionsFor'))) return;
                void assets.run('delete-sets', async signal => {
                  await api.deleteTriggerSets(projectId, skillName, signal);
                  if (!signal.aborted) finishSet();
                });
              }}>{t('evaluation.triggerEvaluation.deleteAllVersions')}</Button>}
          </div>}
          {editor && <TriggerSetEditor projectId={projectId} skillName={skillName} original={editor.original}
            onSave={finishSet} onClose={() => setEditor(undefined)} />}

          {sets?.data && !activeSet && <p className="text-sm text-foreground-muted">{t('evaluation.triggerEvaluation.thisSkillHasNoTriggerDataset')}</p>}
          {activeSet && (
            <>
              <p className="text-sm">{t('evaluation.triggerEvaluation.vCases', { version: activeSet.version, value2: setStatus(t)[activeSet.status], length: activeSet.items.length })}</p>
              {activeSet.description && <p className="text-sm text-foreground-muted">{activeSet.description}</p>}
              <ul className="divide-y divide-border rounded-md border border-border text-sm">
                {activeSet.items.map(item => <li key={item.id} className="break-words p-2">
                  {item.query} · {item.shouldTrigger ? t('evaluation.triggerEvaluation.shouldTrigger') : t('evaluation.triggerEvaluation.shouldNotTrigger')}
                  {item.rationale && <p className="text-foreground-muted">{item.rationale}</p>}
                </li>)}
              </ul>
            </>
          )}
        </div>
      </details>
      <details className={sectionClass} data-trigger-section="execution">
        <summary className={sectionSummaryClass}>{t('evaluation.triggerEvaluation.executionSection')}</summary>
        <div className={sectionBodyClass}>
          {activeSet?.status === 'ready' && activeSet.items.length > 0 && (
            <form className="flex flex-wrap items-end gap-3" onSubmit={event => void start(event, activeSet)}>
              <label className="grid gap-1 text-sm">{t('evaluation.triggerEvaluation.runsPerCase')}<Input name="runsPerQuery" type="number" min="1" max="10" defaultValue="1" required disabled={runs.busy} /></label>
              <label className="grid gap-1 text-sm">{t('evaluation.triggerEvaluation.triggerRateThreshold')}<Input name="triggerThreshold" type="number" min="0" max="1" step="0.01" defaultValue="0.5" required disabled={runs.busy} /></label>
              <label className="grid gap-1 text-sm">{t('evaluation.triggerEvaluation.timeoutPerRunMs')}<Input name="timeoutMs" type="number" min="5000" max="300000" defaultValue="60000" required disabled={runs.busy} /></label>
              <label className="grid gap-1 text-sm">{t('evaluation.triggerEvaluation.concurrency')}<Input name="concurrency" type="number" min="1" max="10" defaultValue="5" required disabled={runs.busy} /></label>
              <Button type="submit" size="sm" disabled={runs.busy || version === undefined || !runHistory?.data || Boolean(activeRun)}>
                {runs.busy ? t('evaluation.triggerEvaluation.submitting') : activeRun ? t('evaluation.triggerEvaluation.evaluationInProgress') : t('evaluation.triggerEvaluation.startEvaluation')}
              </Button>
            </form>
          )}
          <h2 className="text-sm font-medium">{t('evaluation.triggerEvaluation.evaluationHistory')}</h2>
          {runHistory?.data && <TriggerHistory runs={runHistory.data.runs} selectedId={displayedRun?.id} onSelect={id => {
            setSelectedRunId(id);
            setResultOpen(true);
          }} />}
        </div>
      </details>
      <details className={sectionClass} data-trigger-section="result" open={resultOpen} onToggle={event => setResultOpen(event.currentTarget.open)}>
        <summary className={sectionSummaryClass}>{t('evaluation.triggerEvaluation.resultSection')}</summary>
        <div className={sectionBodyClass}>
          {skill?.data && <InsightReadState state={runHistory} loading={t('evaluation.triggerEvaluation.loadingEvaluationHistory')} />}
          {displayedRun ? <>
            {latestRun && displayedRun.id !== latestRun.id && <Button type="button" size="sm" variant="outline" onClick={() => setSelectedRunId(undefined)}>
              {t('evaluation.triggerEvaluation.backToLatest')}
            </Button>}
            <TriggerResult run={displayedRun} />
          </> : runHistory?.data && <p className="text-sm text-foreground-muted">{t('evaluation.triggerEvaluation.noTriggerEvaluationsYet')}</p>}
        </div>
      </details>
    </>
  );
}

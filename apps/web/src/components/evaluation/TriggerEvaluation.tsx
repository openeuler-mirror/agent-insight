'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/shell/PageContainer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createModelConfigClient } from '@/lib/api/model-config';
import { createSkillLibraryClient } from '@/lib/api/skill-library';
import { importTriggerJson } from '@/lib/api/trigger-set-import';
import { ApiRequestError, errorMessage } from '@/lib/api/observation';
import { createSpecializedEvaluationApi, type TriggerRun, type TriggerSet } from '@/lib/api/specialized-evaluation';
import { formatMetric, InsightReadState, insightSelectClass, useInsightRead } from './InsightReadState';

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

function TriggerHistory({ runs }: { runs: TriggerRun[] }) {
  const { t, localeTag } = useI18n();
  if (!runs.length) return <p className="text-sm text-foreground-muted">{t('evaluation.triggerEvaluation.noTriggerEvaluationsYet')}</p>;
  return (
    <ul className="space-y-2">
      {runs.map(run => (
        <li key={run.id} className="rounded-md border border-border p-3 text-sm">
          <p className="font-medium">{new Date(run.createdAt).toLocaleString(localeTag)} · v{run.skillVersion} · {runStatus(t)[run.status]}</p>
          {run.status === 'done' && <p className="mt-1 text-foreground-muted">
            {t('evaluation.triggerEvaluation.passRateTruePositiveRateFalse', { value1: percent(run.passRate, localeTag), value2: percent(run.truePositiveRate, localeTag), value3: percent(run.falsePositiveRate, localeTag) })}
          </p>}
          {run.status === 'failed' && <p role="alert" className="mt-1 break-words text-error">
             {run.error ? errorMessage(new ApiRequestError(500, run.error)) :
              t('evaluation.triggerEvaluation.triggerEvaluationFailed', { value1: run.errorCode ?? 'TRIGGER_EVALUATION_FAILED' }) +
              (run.errorId ? t('evaluation.triggerEvaluation.errorId') + run.errorId : '')}
          </p>}
          {run.results.length > 0 && <details className="mt-2">
            <summary className="cursor-pointer text-primary">{t('evaluation.triggerEvaluation.viewCaseResults')}</summary>
            <ul className="mt-2 space-y-1">
              {run.results.map(result => <li key={result.itemId} className="break-words">
                {t('evaluation.triggerEvaluation.ofTriggered', { query: result.query, value2: result.pass ? t('evaluation.triggerEvaluation.passed') : t('evaluation.triggerEvaluation.failed2'), value3: result.shouldTrigger ? t('evaluation.triggerEvaluation.expectedToTrigger') : t('evaluation.triggerEvaluation.expectedNotToTrigger'), runsTriggered: result.runsTriggered, runsTotal: result.runsTotal })}
              </li>)}
            </ul>
          </details>}
        </li>
      ))}
    </ul>
  );
}

export function TriggerEvaluation({ projectId, skillName, initialVersion }: { projectId: string; skillName: string; initialVersion?: number }) {
  const { t } = useI18n();
  const [selectedVersion, setSelectedVersion] = useState(initialVersion);
  const [refreshSkill, setRefreshSkill] = useState(0);
  const [setId, setSetId] = useState('');
  const [refreshSets, setRefreshSets] = useState(0);
  const [refreshRuns, setRefreshRuns] = useState(0);
  const [editor, setEditor] = useState<{ original: TriggerSet | null }>();
  const [modelId, setModelId] = useState('');
  const [notice, setNotice] = useState('');
  const assets = useEvaluationMutation();
  const runs = useEvaluationMutation();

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
  const runHistory = useInsightRead(readRuns, Boolean(skill));
  const readModels = useCallback((signal: AbortSignal) => models.getSettings(projectId, signal), [projectId]);
  const modelSettings = useInsightRead(readModels);
  const activeRun = runHistory?.data?.runs.find(run => run.status === 'running');
  const versions = sets?.data?.versions ?? [];
  const drafting = versions.find(set => set.status === 'drafting');
  const failedDraft = versions.find(set => set.status === 'failed');
  const latest = versions.filter(set => set.status === 'ready').sort((a, b) => b.version - a.version)[0];
  const activeSet = sets?.data?.set;
  const canEdit = Boolean(sets?.data && !drafting && (!latest || activeSet?.id === latest.id));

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
      <div className="mb-4 flex flex-wrap gap-3">
        <label className="grid gap-1 text-sm">{t('evaluation.triggerEvaluation.skillVersion')}
          <select className={insightSelectClass} value={version ?? ''} disabled={runs.busy || !availableVersions.length}
            onChange={event => changeVersion(Number(event.target.value))}>
            {!availableVersions.length && <option value="">{t('evaluation.triggerEvaluation.allVersions')}</option>}
            {availableVersions.map(item => <option key={item} value={item}>
              v{item}{item === activeVersion ? ' · ' + t('skill.versions.current') : ''}
            </option>)}
          </select>
        </label>
        {!!sets?.data?.versions.length && <label className="grid gap-1 text-sm">{t('evaluation.triggerEvaluation.triggerDatasetVersion')}
          <select className={insightSelectClass} value={setId} disabled={assets.busy || Boolean(editor)} onChange={event => setSetId(event.target.value)}>
            <option value="">{t('evaluation.triggerEvaluation.currentVersion')}</option>
            {sets.data.versions.map(set => <option key={set.id} value={set.id}>v{set.version} · {setStatus(t)[set.status]}</option>)}
          </select>
        </label>}
      </div>
      <section className="mb-5 space-y-2">
        <h2 className="font-semibold">{t('evaluation.triggerEvaluation.triggerDataset')}</h2>
        <InsightReadState state={sets} loading={t('evaluation.triggerEvaluation.loadingTriggerDataset')} />
        <label className="grid max-w-sm gap-1 text-sm">{t('evaluation.triggerEvaluation.modelForEvaluationOrDrafting')}
          <select className={insightSelectClass} value={modelId} disabled={runs.busy || assets.busy} onChange={event => setModelId(event.target.value)}>
            <option value="">{t('evaluation.triggerEvaluation.currentlyEnabledModel')}</option>
            {modelSettings?.data?.configs.map(model => <option key={model.id} value={model.id}>{model.name} · {model.model ?? model.id}</option>)}
          </select>
        </label>
        {Boolean(modelSettings?.error) && <InsightReadState state={modelSettings} loading="" />}
        {notice && <p role="status" className="text-sm">{notice}</p>}
        {drafting && <p role="status" className="text-sm">{t('evaluation.triggerEvaluation.draftingDatasetV', { version: drafting.version })}</p>}
        {!drafting && failedDraft && <p role="alert" className="text-sm text-error">{t('evaluation.triggerEvaluation.couldNotDraftDatasetV', { version: failedDraft.version }) + ' · TRIGGER_DRAFT_FAILED'}</p>}
        {(assets.error || runs.error) && <p role="alert" className="break-words text-sm text-error">{assets.error || runs.error}</p>}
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
            {activeSet.status === 'ready' && activeSet.items.length > 0 && (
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
          </>
        )}
        {activeRun && <Button size="sm" type="button" variant="outline" disabled={runs.busy} onClick={() => {
          if (!window.confirm(t('evaluation.triggerEvaluation.stopThisEvaluationIncompleteResultsWill'))) return;
          void runs.run('cancel:' + activeRun.id, async signal => {
            await api.cancelTriggerRun(projectId, skillName, activeRun.id, signal);
            if (!signal.aborted) setRefreshRuns(value => value + 1);
          });
        }}>{t('evaluation.triggerEvaluation.stopEvaluation')}</Button>}
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">{t('evaluation.triggerEvaluation.evaluationHistory')}</h2>
        <InsightReadState state={runHistory} loading={t('evaluation.triggerEvaluation.loadingEvaluationHistory')} />
        {runHistory?.data && <TriggerHistory runs={runHistory.data.runs} />}
      </section>
    </>
  );
}

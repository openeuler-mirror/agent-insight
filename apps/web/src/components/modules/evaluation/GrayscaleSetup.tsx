'use client';

import { useCallback, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createEvaluationClient } from '@/lib/api/modules/evaluation/evaluation';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { createOptimizationClient } from '@/lib/api/modules/optimization/optimization';
import { createSpecializedEvaluationApi, type GrayscaleSetup as Setup } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { useEvaluationMutation } from './useEvaluationMutation';
import { InsightReadState, insightSelectClass, useInsightRead } from '../../shared/feedback/InsightReadState';
import { useI18n } from '@/i18n/provider';

const api = createSpecializedEvaluationApi();
const evaluation = createEvaluationClient();
const optimization = createOptimizationClient();
const observation = createObservationClient();
const select = 'ml-2 ' + insightSelectClass;

export function GrayscaleSetup({ projectId, initialSkill, initialVersion, onCreated }: {
  projectId: string; initialSkill?: string; initialVersion?: number; onCreated: (id: string) => void;
}) {
  const { t } = useI18n();
  const mutation = useEvaluationMutation();
  const [skill, setSkill] = useState(initialSkill ?? '');
  const [control, setControl] = useState('');
  const [trial, setTrial] = useState(initialVersion === undefined ? '' : String(initialVersion));
  const [source, setSource] = useState<'dataset' | 'trace'>('dataset');
  const [datasetId, setDatasetId] = useState('');
  const [executionTarget, setExecutionTarget] = useState('');
  const [selectedTraces, setSelectedTraces] = useState<string[]>([]);
  const [selectedEvaluators, setSelectedEvaluators] = useState<string[]>([]);
  const read = useCallback((signal: AbortSignal) => Promise.all([
    optimization.listSkills(projectId, signal), evaluation.list(projectId, undefined, signal),
    evaluation.listEvaluators(projectId, signal), evaluation.listExecutionTargets(projectId, signal),
  ]), [projectId]);
  const readTrace = useCallback((signal: AbortSignal) => observation.list(projectId, signal), [projectId]);
  const assets = useInsightRead(read);
  const traces = useInsightRead(readTrace, source === 'trace');
  const resolved = assets?.data?.[0].items.find(item => item.name === skill);
  const dataset = assets?.data?.[1].items.find(item => item.id === datasetId);
  const traceRefs = traces?.data?.items.filter(item => selectedTraces.includes(item.traceId))
    .map(({ traceId, revision }) => ({ traceId, revision })) ?? [];
  const canSave = Boolean(resolved && Number(trial) && selectedEvaluators.length &&
    (source === 'dataset' ? dataset && executionTarget : traceRefs.length));
  return <form className="mb-4 space-y-3 rounded-md border border-border p-4 text-sm" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const taskName = String(form.get('taskName') ?? '').trim();
    if (!canSave || !taskName) return;
    const setup: Setup = {
      taskName,
      taskDescription: String(form.get('taskDescription') ?? '').trim(),
      skillName: skill,
      versionA: control ? Number(control) : null,
      versionB: Number(trial),
      autoEval: form.get('autoEval') === 'on',
      evaluators: (assets?.data?.[2].items ?? []).filter(item => selectedEvaluators.includes(JSON.stringify([item.key, item.version])))
        .map(({ key, version }) => ({ key, version })),
      source: source === 'dataset' && dataset
        ? { kind: 'dataset', dataset: { id: dataset.id, revision: dataset.revision, digest: dataset.digest }, executionTarget }
        : { kind: 'trace', traces: traceRefs },
    };
    void mutation.run(JSON.stringify(setup), async (signal, key) => {
      const created = await api.createGrayscaleTask(projectId, setup, key, signal);
      if (!signal.aborted) onCreated(created.id);
    });
  }}>
    <h2 className="font-medium">{t('evaluation.grayscaleSetup.newABTask')}</h2>
    <InsightReadState state={assets} loading={t('evaluation.grayscaleSetup.loadingPinnedAssets')} />
    {mutation.error && <p role="alert" className="text-error">{mutation.error}</p>}
    {assets?.data && <fieldset disabled={mutation.busy} className="space-y-2">
      <label className="block">{t('evaluation.grayscaleSetup.taskName')}<Input name="taskName" maxLength={120} required /></label>
      <label className="block">{t('evaluation.grayscaleSetup.description')}<Input name="taskDescription" maxLength={1000} /></label>
      <label className="block">Skill<select className={select} value={skill} onChange={event => {
        setSkill(event.target.value); setTrial(''); setControl('');
      }}>
        <option value="">{t('evaluation.grayscaleSetup.selectASkill')}</option>{assets.data[0].items.map(item => <option key={item.name}>{item.name}</option>)}
      </select></label>
      <div className="flex flex-wrap gap-3">
        <label>{t('evaluation.grayscaleSetup.controlVersion')}<select className={select} value={control} onChange={event => setControl(event.target.value)}>
          <option value="">{t('evaluation.grayscaleSetup.noSkill')}</option>{resolved?.versions.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
        </select></label>
        <label>{t('evaluation.grayscaleSetup.treatmentVersion')}<select className={select} value={trial} onChange={event => setTrial(event.target.value)}>
          <option value="">{t('evaluation.grayscaleSetup.selectAVersion')}</option>{resolved?.versions.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
        </select></label>
      </div>
      <label className="block">{t('evaluation.grayscaleSetup.caseSource')}<select className={select} value={source} onChange={event => setSource(event.target.value === 'trace' ? 'trace' : 'dataset')}>
        <option value="dataset">{t('evaluation.grayscaleSetup.pinnedDataset')}</option><option value="trace">{t('evaluation.grayscaleSetup.existingTraces')}</option>
      </select></label>
      {source === 'dataset' ? <>
        <label className="block">{t('evaluation.grayscaleSetup.datasets')}<select className={select} value={datasetId} onChange={event => setDatasetId(event.target.value)}>
          <option value="">{t('evaluation.grayscaleSetup.selectADataset')}</option>{assets.data[1].items.map(item => <option key={item.id} value={item.id}>{item.name} · {item.revision}</option>)}
        </select></label>
        <label className="block">{t('evaluation.grayscaleSetup.executionTarget')}<select className={select} value={executionTarget} onChange={event => setExecutionTarget(event.target.value)}>
          <option value="">{t('evaluation.grayscaleSetup.selectATarget')}</option>{assets.data[3].items.map(item => <option key={item.key} value={item.key}>{item.key} · {item.version}</option>)}
        </select></label>
      </> : <>
        <InsightReadState state={traces} loading={t('evaluation.grayscaleSetup.readingTrace')} />
        <ul className="max-h-40 overflow-auto">{traces?.data?.items.map(item => <li key={item.traceId}>
          <label className="flex gap-2"><input type="checkbox" checked={selectedTraces.includes(item.traceId)}
            disabled={selectedTraces.length >= 100 && !selectedTraces.includes(item.traceId)} onChange={event =>
              setSelectedTraces(current => event.target.checked ? [...current, item.traceId] : current.filter(id => id !== item.traceId))} />{item.name || item.traceId}</label>
        </li>)}</ul>
      </>}
      <fieldset><legend>{t('evaluation.grayscaleSetup.evaluators')}</legend>{assets.data[2].items.map(item => {
        const id = JSON.stringify([item.key, item.version]);
        return <label key={id} className="flex gap-2"><input type="checkbox" checked={selectedEvaluators.includes(id)} onChange={event =>
          setSelectedEvaluators(current => event.target.checked ? [...current, id] : current.filter(value => value !== id))} />{item.key} · {item.version}</label>;
      })}</fieldset>
      <label className="flex gap-2"><input type="checkbox" name="autoEval" defaultChecked />{t('evaluation.grayscaleSetup.evaluateAutomaticallyAfterExecution')}</label>
      <Button size="sm" type="submit" disabled={!canSave}>{t('evaluation.grayscaleSetup.createABTask')}</Button>
    </fieldset>}
  </form>;
}

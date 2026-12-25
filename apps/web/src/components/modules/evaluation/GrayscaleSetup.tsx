'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { useCallback, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { createEvaluationClient } from '@/lib/api/modules/evaluation/evaluation';
import { createObservationClient } from '@/lib/api/modules/observation/observation';
import { createOptimizationClient } from '@/lib/api/modules/optimization/optimization';
import { createSpecializedEvaluationApi, type GrayscaleSetup as Setup } from '@/lib/api/modules/evaluation/specialized-evaluation';
import { useEvaluationMutation } from './useEvaluationMutation';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { useI18n } from '@/i18n/provider';

const api = createSpecializedEvaluationApi();
const evaluation = createEvaluationClient();
const optimization = createOptimizationClient();
const observation = createObservationClient();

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
      <label className="block">Skill
        <ChoiceSelect label="Skill" className="ml-2 w-72" value={skill} onValueChange={nextValue => {
          setSkill(nextValue); setTrial(''); setControl('');
        }}>
          <option value="">{t('evaluation.grayscaleSetup.selectASkill')}</option>{assets.data[0].items.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
        </ChoiceSelect>
      </label>
      <div className="flex flex-wrap gap-3">
        <label>{t('evaluation.grayscaleSetup.controlVersion')}
          <ChoiceSelect label={t('evaluation.grayscaleSetup.controlVersion')} className="ml-2 min-w-32" value={control}
            onValueChange={setControl}>
            <option value="">{t('evaluation.grayscaleSetup.noSkill')}</option>{resolved?.versions.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
          </ChoiceSelect>
        </label>
        <label>{t('evaluation.grayscaleSetup.treatmentVersion')}
          <ChoiceSelect label={t('evaluation.grayscaleSetup.treatmentVersion')} className="ml-2 min-w-32" value={trial}
            onValueChange={setTrial}>
            <option value="">{t('evaluation.grayscaleSetup.selectAVersion')}</option>{resolved?.versions.map(item => <option key={item.version} value={item.version}>v{item.version}</option>)}
          </ChoiceSelect>
        </label>
      </div>
      <label className="block">{t('evaluation.grayscaleSetup.caseSource')}
        <ChoiceSelect label={t('evaluation.grayscaleSetup.caseSource')} className="ml-2 w-72" value={source}
          onValueChange={nextValue => setSource(nextValue === 'trace' ? 'trace' : 'dataset')}>
          <option value="dataset">{t('evaluation.grayscaleSetup.pinnedDataset')}</option><option value="trace">{t('evaluation.grayscaleSetup.existingTraces')}</option>
        </ChoiceSelect>
      </label>
      {source === 'dataset' ? <>
        <label className="block">{t('evaluation.grayscaleSetup.datasets')}
          <ChoiceSelect label={t('evaluation.grayscaleSetup.datasets')} className="ml-2 w-72" value={datasetId}
            onValueChange={setDatasetId}>
            <option value="">{t('evaluation.grayscaleSetup.selectADataset')}</option>{assets.data[1].items.map(item => <option key={item.id} value={item.id}>{item.name} · {item.revision}</option>)}
          </ChoiceSelect>
        </label>
        <label className="block">{t('evaluation.grayscaleSetup.executionTarget')}
          <ChoiceSelect label={t('evaluation.grayscaleSetup.executionTarget')} className="ml-2 w-72" value={executionTarget}
            onValueChange={setExecutionTarget}>
            <option value="">{t('evaluation.grayscaleSetup.selectATarget')}</option>{assets.data[3].items.map(item => <option key={item.key} value={item.key}>{item.key} · {item.version}</option>)}
          </ChoiceSelect>
        </label>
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

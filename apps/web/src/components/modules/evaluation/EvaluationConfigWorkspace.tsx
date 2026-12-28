'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/shared/layout/PageContainer';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import {
  createEvaluationConfigApi, type ConfigKind, type EvaluationConfig, type EvaluationConfigDraft,
  type EvaluationConfigInput, type ExpectedSkill, type RoutingBackfill,
} from '@/lib/api/modules/evaluation/evaluation-config';
import { InsightReadState, useInsightRead } from '../../shared/feedback/InsightReadState';
import { useEvaluationMutation } from './useEvaluationMutation';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';

const api = createEvaluationConfigApi();
const kindNames = (t: Translate): Record<ConfigKind, string> => ({ routing: t('evaluation.evaluationConfigWorkspace.routing'), outcome: t('evaluation.evaluationConfigWorkspace.outcome'), combined: t('evaluation.evaluationConfigWorkspace.routingAndOutcome') });
const statuses = (t: Translate) => ({ parsing: t('evaluation.evaluationConfigWorkspace.parsing'), completed: t('evaluation.evaluationConfigWorkspace.parsed'), failed: t('evaluation.evaluationConfigWorkspace.parseFailed') });
const fieldClass = 'block w-full rounded-md border border-border bg-background p-2';

function readExpectedSkills(value: string): ExpectedSkill[] {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const match = /^(.*?)@(\d+)$/.exec(line);
    return match ? { skill: match[1].trim(), version: Number(match[2]) } : { skill: line, version: null };
  });
}

function NewConfig({ projectId, onSaved }: { projectId: string; onSaved: (id: string) => void }) {
  const { t } = useI18n();
  const mutation = useEvaluationMutation();
  const [datasetType, setDatasetType] = useState<ConfigKind>('routing');
  const [validation, setValidation] = useState('');
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidation('');
    const form = new FormData(event.currentTarget);
    const query = String(form.get('query') ?? '').trim();
    const skill = String(form.get('skill') ?? '').trim();
    const version = String(form.get('skillVersion') ?? '').trim();
    const expectedSkills = readExpectedSkills(String(form.get('expectedSkills') ?? ''));
    const standardAnswer = String(form.get('standardAnswer') ?? '').trim();
    const upload = form.get('document');
    const document = upload instanceof File && upload.size > 0 ? upload : undefined;
    if (datasetType === 'routing' && (!query || (!skill && !expectedSkills.length))) {
      setValidation(t('evaluation.evaluationConfigWorkspace.routingConfigurationsRequireAQueryAnd') + ' · WEB_EVAL_CONFIG_ROUTING_REQUIRED');
      return;
    }
    if (datasetType !== 'routing' && (!skill || (!standardAnswer && !document))) {
      setValidation(t('evaluation.evaluationConfigWorkspace.outcomeConfigurationsRequireATargetSkill') + ' · WEB_EVAL_CONFIG_OUTCOME_REQUIRED');
      return;
    }
    if (expectedSkills.some(item => !item.skill || (item.version !== null && !Number.isSafeInteger(item.version)))) {
      setValidation(t('evaluation.evaluationConfigWorkspace.checkTheExpectedSkillNamesAnd') + ' · WEB_EVAL_CONFIG_EXPECTED_SKILL_INVALID');
      return;
    }
    const draft: EvaluationConfigInput = {
      datasetType, query: query || null, skill: skill || undefined,
      skillVersion: version === '' ? null : Number(version), expectedSkills, standardAnswer,
    };
    const fileIdentity = document && [document.name, document.size, document.lastModified];
    void mutation.run(JSON.stringify([draft, fileIdentity]), async (signal, key) => {
      const result = await api.create(projectId, draft, document, key, signal);
      if (!signal.aborted) onSaved(result.id);
    });
  }
  return <form className="space-y-3 rounded-md border border-border p-4" onSubmit={create}>
    <h2 className="font-medium">{t('evaluation.evaluationConfigWorkspace.newConfiguration')}</h2>
    <fieldset disabled={mutation.busy} className="space-y-3 text-sm">
      <label className="grid max-w-xs gap-1">{t('evaluation.evaluationConfigWorkspace.configurationType')}
        <ChoiceSelect label={t('evaluation.evaluationConfigWorkspace.configurationType')} className="w-full" value={datasetType}
          onValueChange={nextValue => setDatasetType(nextValue as ConfigKind)}>
          {Object.entries(kindNames(t)).map(([value, title]) => <option value={value} key={value}>{title}</option>)}
        </ChoiceSelect>
      </label>
      <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.query')}<textarea className={fieldClass} name="query" required={datasetType === 'routing'} /></label>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.targetSkill')}<Input name="skill" required={datasetType !== 'routing'} /></label>
        <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.targetVersion')}<Input name="skillVersion" type="number" min={0} step={1} placeholder={t('evaluation.evaluationConfigWorkspace.optional')} /></label>
      </div>
      {datasetType !== 'outcome' && <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.expectedSkillsOnePerLineAs')}
        <textarea className={fieldClass} name="expectedSkills" placeholder={t('evaluation.evaluationConfigWorkspace.eGSupportAgent')} />
      </label>}
      {datasetType !== 'routing' && <>
        <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.referenceAnswer')}<textarea className={fieldClass} name="standardAnswer" /></label>
        <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.caseDocumentPdfOrText')}<Input name="document" type="file" accept=".pdf,.txt,.md,.json,.csv,text/*,application/pdf" /></label>
      </>}
      <Button type="submit" size="sm">{mutation.busy ? t('evaluation.evaluationConfigWorkspace.submitting') : t('evaluation.evaluationConfigWorkspace.saveAndParse')}</Button>
    </fieldset>
    {(validation || mutation.error) && <p role="alert" className="text-sm text-error">{validation || mutation.error}</p>}
  </form>;
}

function ConfigStatus({ projectId, id, onChange }: { projectId: string; id: string; onChange: () => void }) {
  const { t } = useI18n();
  const mutation = useEvaluationMutation();
  const [poll, setPoll] = useState(0);
  const read = useCallback((signal: AbortSignal) => api.status(projectId, id, signal), [projectId, id, poll]);
  const status = useInsightRead(read);
  const row = status?.data;
  useEffect(() => {
    if (row?.parseStatus !== 'parsing') return;
    const timer = window.setTimeout(() => setPoll(value => value + 1), 2000);
    return () => window.clearTimeout(timer);
  }, [row]);
  return <section className="space-y-3 rounded-md border border-border p-4 text-sm">
    <div className="flex items-center gap-2">
      <h2 className="mr-auto font-medium">{t('evaluation.evaluationConfigWorkspace.configurationDetails')}</h2>
      <Button size="sm" variant="outline" onClick={() => setPoll(value => value + 1)}>{t('evaluation.evaluationConfigWorkspace.refresh')}</Button>
      {row?.editable && <Button size="sm" variant="outline" disabled={row.parseStatus === 'parsing' || mutation.busy}
        onClick={() => void mutation.run('reparse:' + id, async (signal, key) => {
          await api.reparse(projectId, id, key, signal);
          if (!signal.aborted) { setPoll(value => value + 1); onChange(); }
        })}>{t('evaluation.evaluationConfigWorkspace.reParse')}</Button>}
    </div>
    <InsightReadState state={status} loading={t('evaluation.evaluationConfigWorkspace.loadingParsingStatus')} />
    {mutation.error && <p role="alert" className="text-error">{mutation.error}</p>}
    {row && <ConfigDetail row={row} />}
  </section>;
}

function ConfigDetail({ row }: { row: EvaluationConfig }) {
  const { t } = useI18n();
  return <dl className="grid gap-3">
    <div><dt className="font-medium">{t('evaluation.evaluationConfigWorkspace.progress')}</dt><dd>{statuses(t)[row.parseStatus]}</dd>
      {row.parseStatus === 'failed' && <dd className="text-error" role="alert">
        {row.error ? t('web.errors.request.details', { message: row.error.code === 'EVALUATION_CONFIG_MODEL_REQUIRED'
          ? t('evaluation.evaluationConfigWorkspace.modelRequired') : row.error.message,
        code: row.error.code, errorId: row.error.error_id, requestId: row.error.request_id }) : t('evaluation.evaluationConfigWorkspace.parsingDidNotComplete') + ' · EVALUATION_CONFIG_PARSE_FAILED'}
      </dd>}</div>
    {row.query && <div><dt className="font-medium">{t('evaluation.evaluationConfigWorkspace.query')}</dt><dd className="whitespace-pre-wrap break-words">{row.query}</dd></div>}
    {row.skill && <div><dt className="font-medium">{t('evaluation.evaluationConfigWorkspace.targetSkill')}</dt><dd>{row.skill}{row.skillVersion != null && ' · v' + row.skillVersion}</dd></div>}
    {row.expectedSkills?.length ? <div><dt className="font-medium">{t('evaluation.evaluationConfigWorkspace.expectedSkills')}</dt><dd>{row.expectedSkills.map(({ skill, version }) =>
      skill + (version == null ? '' : ' v' + version)).join(t('evaluation.shared.listSeparator'))}</dd></div> : null}
    {row.routingIntent && <div><dt className="font-medium">{t('evaluation.evaluationConfigWorkspace.routingIntent')}</dt><dd>{row.routingIntent}</dd></div>}
    {row.routingAnchors?.length ? <div><dt className="font-medium">{t('evaluation.evaluationConfigWorkspace.routingAnchors')}</dt><dd>{row.routingAnchors.join(t('evaluation.shared.listSeparator'))}</dd></div> : null}
    {row.standardAnswer && <div><dt className="font-medium">{t('evaluation.evaluationConfigWorkspace.referenceAnswer')}</dt><dd className="whitespace-pre-wrap break-words">{row.standardAnswer}</dd></div>}
    {([[t('evaluation.evaluationConfigWorkspace.rootCause'), row.rootCauses], [t('evaluation.evaluationConfigWorkspace.keyActions'), row.keyActions], [t('evaluation.evaluationConfigWorkspace.parsedKeyActions'), row.extractedKeyActions]] as const)
      .map(([label, value]) => value?.length ? <div key={label}><dt className="font-medium">{label}</dt><dd><ul className="list-inside list-disc">
        {value.map((point, index) => <li key={index}>{t('evaluation.evaluationConfigWorkspace.weight', { content: point.content, weight: point.weight })}</li>)}
      </ul></dd></div> : null)}
  </dl>;
}

function ConfigMaintenance({ projectId, canBackfillAll, ready, onChange }: {
  projectId: string; canBackfillAll: boolean; ready: boolean; onChange: () => void;
}) {
  const { t } = useI18n();
  const mutation = useEvaluationMutation();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [backfill, setBackfill] = useState<RoutingBackfill>();
  function replace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setNotice('');
    const text = String(new FormData(event.currentTarget).get('configs') ?? '').trim();
    let configs: EvaluationConfigDraft[];
    try {
      const value: unknown = JSON.parse(text);
      if (!Array.isArray(value) || !value.every(item => item && Object.hasOwn(kindNames(t), item.datasetType))) throw new Error();
      configs = value;
    } catch {
      setError(t('evaluation.evaluationConfigWorkspace.enterAJsonArrayOfConfigurations') + ' · WEB_EVAL_CONFIG_IMPORT_INVALID');
      return;
    }
    if (!window.confirm(t('evaluation.evaluationConfigWorkspace.replaceAllEvaluationConfigurationsForThis') + configs.length + t('evaluation.evaluationConfigWorkspace.configurations'))) return;
    void mutation.run('replace:' + text, async (signal, key) => {
      await api.replace(projectId, configs, key, signal);
      if (!signal.aborted) { setNotice(t('evaluation.evaluationConfigWorkspace.batchReplacementSaved')); onChange(); }
    });
  }
  function fill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = new FormData(event.currentTarget);
    const options = { limit: Number(form.get('limit')), concurrency: Number(form.get('concurrency')),
      includeCompleted: form.has('includeCompleted'), allUsers: canBackfillAll && form.has('allUsers') };
    if (options.allUsers && !window.confirm(t('evaluation.evaluationConfigWorkspace.completeRoutingInformationForEveryAccount'))) return;
    void mutation.run(JSON.stringify(['backfill', options]), async (signal, key) => {
      const result = await api.backfill(projectId, options, key, signal);
      if (!signal.aborted) { setBackfill(result); onChange(); }
    });
  }
  return <details className="space-y-3 rounded-md border border-border p-4">
    <summary className="cursor-pointer font-medium">{t('evaluation.evaluationConfigWorkspace.batchMaintenance')}</summary>
    <form className="space-y-2 border-b border-border pb-4 text-sm" onSubmit={replace}>
      <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.batchReplacementJsonArray')}<textarea className={fieldClass} rows={4} name="configs" required
        placeholder={t('evaluation.evaluationConfigWorkspace.datasettypeOutcomeSkillSupportAgentStandardanswer')} /></label>
      <Button type="submit" size="sm" variant="outline" disabled={mutation.busy || !ready}>{t('evaluation.evaluationConfigWorkspace.replaceThisAccountSConfigurations')}</Button>
    </form>
    <form className="space-y-2 text-sm" onSubmit={fill}>
      <h2 className="font-medium">{t('evaluation.evaluationConfigWorkspace.completeRoutingIntentAndAnchors')}</h2>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.maximumConfigurationsToProcess')}<Input name="limit" type="number" min={1} max={50} defaultValue={10} required /></label>
        <label className="grid gap-1">{t('evaluation.evaluationConfigWorkspace.concurrency')}<Input name="concurrency" type="number" min={1} max={4} defaultValue={3} required /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" name="includeCompleted" />{t('evaluation.evaluationConfigWorkspace.includeConfigurationsWithAnExistingRouting')}</label>
      {canBackfillAll && <label className="flex items-center gap-2"><input type="checkbox" name="allUsers" />{t('evaluation.evaluationConfigWorkspace.processAllAccountsInThisProject')}</label>}
      <Button type="submit" size="sm" variant="outline" disabled={mutation.busy || !ready}>{t('evaluation.evaluationConfigWorkspace.startProcessing')}</Button>
    </form>
    {(error || mutation.error) && <p role="alert" className="text-sm text-error">{error || mutation.error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {backfill && <div className="space-y-2 text-sm">
      <p role="status">{t('evaluation.evaluationConfigWorkspace.processedSucceededFailedEstimatedRemaining', { processed: backfill.processed, updated: backfill.updated, failed: backfill.failed, remainingEstimate: backfill.remainingEstimate })}</p>
      <ul className="space-y-1">{backfill.results.map(item => <li key={item.id}>
        {item.query} · {item.status === 'updated' ? [item.intent, ...item.anchors].join(' / ') :
          <span className="text-error">{[item.error.message, item.error.code, item.error.error_id].join(' · ')}</span>}
      </li>)}</ul>
    </div>}
  </details>;
}

export function EvaluationConfigWorkspace({ projectId }: { projectId: string }) {
  const { t } = useI18n();
  const [selectedId, setSelectedId] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [create, setCreate] = useState(false);
  const read = useCallback((signal: AbortSignal) => api.list(projectId, signal), [projectId, refresh]);
  const list = useInsightRead(read);
  const onChange = () => setRefresh(value => value + 1);
  const id = selectedId || list?.data?.items[0]?.id;
  return <div className="space-y-4">
    <Link href="/metrics" className="text-sm text-primary hover:underline">{t('evaluation.evaluationConfigWorkspace.backToEvaluators')}</Link>
    <PageHeader title={t('evaluation.evaluationConfigWorkspace.evaluationConfiguration')} actions={<Button size="sm" onClick={() => setCreate(value => !value)}>
      {create ? t('evaluation.evaluationConfigWorkspace.closeForm') : t('evaluation.evaluationConfigWorkspace.newConfiguration')}
    </Button>} />
    {create && <NewConfig projectId={projectId} onSaved={value => { setSelectedId(value); setCreate(false); onChange(); }} />}
    <InsightReadState state={list} loading={t('evaluation.evaluationConfigWorkspace.loadingEvaluationConfigurations')} />
    <label className="grid max-w-lg gap-1 text-sm">{t('evaluation.evaluationConfigWorkspace.selectAnExistingConfiguration')}
      <ChoiceSelect label={t('evaluation.evaluationConfigWorkspace.selectAnExistingConfiguration')} className="w-full" value={id ?? ''}
        onValueChange={setSelectedId}>
        {!id && <option value="">{t('evaluation.evaluationConfigWorkspace.noConfigurationsYet')}</option>}
        {id && !list?.data?.items.some(row => row.id === id) && <option value={id}>{id}</option>}
        {list?.data?.items.map(row => <option value={row.id} key={row.id}>
          {kindNames(t)[row.datasetType]} · {row.query || row.skill || row.id}
        </option>)}
      </ChoiceSelect>
    </label>
    {id && <ConfigStatus key={id} projectId={projectId} id={id} onChange={onChange} />}
    <ConfigMaintenance projectId={projectId} ready={Boolean(list?.data)} canBackfillAll={Boolean(list?.data?.canBackfillAll)}
      onChange={() => { setSelectedId(''); onChange(); }} />
  </div>;
}

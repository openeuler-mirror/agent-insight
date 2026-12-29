'use client';

import Link from 'next/link';
import { useId, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { Button } from '@/components/shared/ui/button';
import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import type { SkillCandidate, SourceFinding, TraceVerificationTarget, VerificationRound, VerificationSettings } from '@/lib/api/modules/optimization/skill-candidates';
import type { WorkbenchExperiment, WorkbenchExperimentCatalog } from '@/lib/api/modules/evaluation/workbench-evaluation';
import { replayablePoint, groupFindings, manuallyVerified, minTraceTimeout, traceTargetFor, traceTimeoutLimit, sourceConfigurationIssue, verificationCaseGroups, verificationSelection,
  type VerificationDevice } from '@/lib/modules/optimization/experiment-optimization';
import { experimentCaseHref } from '@/lib/modules/evaluation/experiment-case-page';
import { evaluatorLabels } from '@/components/modules/evaluation/EvaluatorCatalog';
import { localizedServiceError } from '@/lib/shared/errors/api-request';
import { evaluatorFailureMessage } from '@/lib/modules/evaluation/experiment-case-progress';
import { comparisonHref } from '@/components/modules/evaluation/useExperimentComparison';
import { box, check, ExperimentSources, field, link, muted, tag } from './ExperimentFindings';
import { FindingSource } from './FindingSource';
import { CandidateDiffPreview } from './CandidateDiffPreview';

const k = 'optimization.experiments.';
const percentage = (score: number, total: number) => total ? Math.round(1000 * score / total) / 10 + '%' : '-';
const passRate = (row: VerificationRound) => percentage(row.initial, row.total) + ' → ' + percentage(row.passed, row.total);

function instanceLabel(device: VerificationDevice) {
  const suffix = ':' + device.agent;
  const clientId = device.key.endsWith(suffix) ? device.key.slice(0, -suffix.length) : device.key;
  return device.hostname && device.hostname !== clientId ? device.hostname + ' · ' + clientId : clientId;
}

function TraceExecution({ target, devices, busy, change }: {
  target: TraceVerificationTarget; devices: VerificationDevice[]; busy: boolean;
  change(target: TraceVerificationTarget): void;
}) {
  const { t } = useI18n();
  const id = useId();
  const { agent, executionTarget, sourceExperimentId, model, agentTimeoutSeconds } = target;
  const agents = [...new Set(devices.map(item => item.agent))].sort();
  const instances = devices.filter(item => item.agent === agent);
  const device = instances.find(item => item.key === executionTarget);
  const max = traceTimeoutLimit(device);
  const timeoutValid = Number.isInteger(agentTimeoutSeconds) && agentTimeoutSeconds >= minTraceTimeout && agentTimeoutSeconds <= max;
  const unavailable = (agent && !instances.length) || (executionTarget && !device) || (model && !device?.models.includes(model));
  const fieldLabel = 'grid min-w-0 gap-1.5 text-xs font-medium text-foreground-secondary';
  return <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2">
    <div className={fieldLabel}>
      <label htmlFor={id + '-agent'}>{t(k + 'agent')}</label>
      <ChoiceSelect id={id + '-agent'} label={t(k + 'agent')} required value={agent} className="w-full"
        placeholder={t(k + 'selectAgent')} disabled={busy || !agents.length}
        options={agents.map(value => ({ value, label: value }))}
        onValueChange={value => change(traceTargetFor(sourceExperimentId, devices, value))} />
    </div>
    <div className={fieldLabel}>
      <label htmlFor={id + '-instance'}>{t(k + 'instance')}</label>
      <ChoiceSelect id={id + '-instance'} label={t(k + 'instance')} required value={executionTarget} className="w-full"
        placeholder={t(k + 'selectInstance')} disabled={busy || !instances.length}
        options={instances.map(item => ({ value:item.key, label:instanceLabel(item), description:item.platform }))}
        onValueChange={key => change(traceTargetFor(sourceExperimentId, devices, agent, key))} />
    </div>
    <div className={fieldLabel}>
      <label htmlFor={id + '-model'}>{t(k + 'model')}</label>
      <ChoiceSelect id={id + '-model'} label={t(k + 'model')} value={model ?? ''} className="w-full" disabled={busy || !device}
        onValueChange={value => change({ ...target, model: value || undefined })}>
        <option value="">{t(k + 'deviceDefault')}</option>
        {device?.models.map(value => <option key={value} value={value}>{value}</option>)}
      </ChoiceSelect>
    </div>
    <div className={fieldLabel}>
      <label htmlFor={id + '-timeout'}>{t(k + 'timeout')}</label>
      <input id={id + '-timeout'} className={field + ' min-w-0 w-full font-normal text-foreground'} type="number" required
        min={minTraceTimeout} max={max} disabled={busy || !device} value={agentTimeoutSeconds || ''} aria-invalid={!timeoutValid}
        onChange={e => change({ ...target, agentTimeoutSeconds:Number(e.target.value) })} />
    </div>
    {unavailable && <p className="text-xs text-error sm:col-span-2">{t(k + 'unavailableInstance')}</p>}
    {!timeoutValid && <p className="text-xs text-error sm:col-span-2">{t(k + 'timeoutLimit', { min:minTraceTimeout, max })}</p>}
  </fieldset>;
}

export function SettingsSummary({ settings }: { settings: VerificationSettings }) {
  const { t } = useI18n();
  return <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
    {[
      ['maxRounds', t(k + 'nRounds', { count:settings.maxRounds })],
      ['scoreThreshold', settings.scoreThreshold === undefined ? t(k + 'legacyRule') : settings.scoreThreshold + ' / 100'],
      ['goal', settings.early ? settings.goal + '%' : t(k + 'off')],
      ['stall', settings.patience ? t(k + 'nRounds', { count:settings.patience }) : t(k + 'off')],
      [settings.scoreThreshold === undefined ? 'legacyProtect' : 'protect', t(k + (settings.protect ? 'enabled' : 'off'))],
    ].map(([key,value]) => <div key={key}><dt className={muted}>{t(k + key)}</dt><dd className="mt-1 font-semibold">{value}</dd></div>)}
  </dl>;
}

export function StrategySummary({ record, experiments, devices, next }: {
  record: SkillCandidate; experiments: WorkbenchExperiment[]; devices: VerificationDevice[]; next(): void;
}) {
  const { t } = useI18n();
  const { settings, points } = record.workflow!;
  const sources = settings?.sources ?? [...new Set(points.filter(replayablePoint).map(point => point.experimentId))];
  return <section className={box + ' space-y-4'}>
    <h2 className="font-semibold">{t(k + 'strategy')}</h2>
    {record.verificationMode === 'manual' && <div className="space-y-1">
      <h3 className="font-medium">{t(k + 'manualMode')}</h3>
      <p className={muted}>{t(k + (settings ? 'manualAfterFailure' : 'manualHint'))}</p>
    </div>}
    {settings && record.verificationMode === 'manual' && <h3 className="font-medium">{t(k + 'priorStrategy')}</h3>}
    {settings ? <SettingsSummary settings={settings} /> : record.verificationMode !== 'manual' && <p className={muted}>{t(k + 'noStrategy')}</p>}
    {points.some(p => !replayablePoint(p)) && <p className={muted}>{t(k + (sources.length ? 'mixedScope' : 'faultScope'))}</p>}
    {!!sources.length && <h3 className="font-medium">{t(k + 'sources')}</h3>}
    <div className="divide-y divide-border">
      {sources.map(id => {
        const target = settings?.traceTargets?.find(item => item.sourceExperimentId === id);
        const device = target && devices.find(item => item.key === target.executionTarget && item.agent === target.agent);
        const review = experiments.find(item => item.id === id)?.review;
        return <div key={id} className="space-y-1 py-2">
          <ExperimentSources id={id} name={points.find(point => replayablePoint(point) && point.experimentId === id)?.experimentName ?? id} />
          {target ? <p className={muted + ' break-all'}>{[t(k + 'traceSource'), target.agent, device ? instanceLabel(device) : target.executionTarget,
            target.model || t(k + 'deviceDefault'), t(k + 'timeoutSummary', { count:target.agentTimeoutSeconds })].join(' · ')}</p>
            : settings && review && <p className={muted + ' break-all'}>{[review.agent, review.host, review.model].filter(Boolean).join(' · ')}</p>}
        </div>;
      })}
    </div>
    <Button onClick={next}>{t(k + 'viewResult')}</Button>
  </section>;
}

export function VerificationPlan({ points, experiments, targets, refresh, refreshStatus, remove, busy, back, verify, resume, initial, offline }: {
  points: Omit<SourceFinding, 'digest'>[]; experiments: WorkbenchExperiment[]; targets: WorkbenchExperimentCatalog['executionTargets'];
  refreshStatus: { loading: boolean; message: string; failed: boolean };
  remove?(sources: { id: string }[]): void;
  refresh(): void; busy: boolean; back(): void;
  resume?: boolean; initial?: VerificationSettings; offline?(): void;
  verify(plan: VerificationSettings): void;
}) {
  const { t, localeTag } = useI18n();
  const labels = evaluatorLabels(t);
  const [choices, setChoices] = useState(() => new Map(initial?.traceTargets?.map(item => [item.sourceExperimentId, item])));
  const roundsId = useId();
  const patienceId = useId();
  const thresholdId = useId();
  const legacy = initial !== undefined && initial.scoreThreshold === undefined;
  const [maxRounds, setRounds] = useState(initial?.maxRounds ?? 1);
  const [threshold, setThreshold] = useState(String(initial?.scoreThreshold ?? 80));
  const scoreThreshold = Number(threshold);
  const validThreshold = threshold !== '' && Number.isInteger(scoreThreshold) && scoreThreshold >= 0 && scoreThreshold <= 100;
  const [goal, setGoal] = useState(initial?.goal ?? 95);
  const [early, setEarly] = useState(initial?.early ?? true);
  const [patience, setPatience] = useState(initial?.patience ?? 0);
  const [protect, setProtect] = useState(initial?.protect ?? true);
  const { rows, devices, total, valid, missing, plan } = verificationSelection(points, experiments, targets, choices);
  const blocked = rows.some(row => row.issue);
  const checking = refreshStatus.loading;
  const hasTraces = !!plan.traceTargets?.length;
  const faults = points.filter(point => !replayablePoint(point));
  if (!rows.length && faults.length) return <section className={box + ' space-y-4'}>
    <h2 className="font-semibold">{t(k + 'manualMode')}</h2>
    <p className="text-foreground-secondary">{t(k + 'faultScope')}</p>
    <ul className="list-disc space-y-2 pl-5">{faults.map(p => <li key={p.id} className="break-words">{p.title}</li>)}</ul>
    <div className="flex items-center justify-end gap-3">
      <Button variant="outline" disabled={busy} onClick={back}>{t(k + 'previous')}</Button>
      <Button disabled={busy || !offline} onClick={offline}>{t(k + (busy ? 'processing' : 'offlineDraft'))}</Button>
    </div>
  </section>;
  return <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[3fr_2fr]">
    <section className={box}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t(k + 'sources')} · {rows.length}</h2>
        <Button type="button" size="sm" variant="outline" disabled={busy || checking} onClick={refresh}>
          <RefreshCw aria-hidden className={checking ? 'motion-safe:animate-spin' : ''} />
          {t(k + (checking ? 'refreshingDevices' : 'refreshDevices'))}
        </Button>
      </div>
      {points.some(point => point.team) && <p className={muted + ' mt-3'}>{t('team.fullReplay')}</p>}
      {refreshStatus.message && <p role={refreshStatus.failed ? 'alert' : 'status'}
        className={'mt-2 text-right text-xs ' + (refreshStatus.failed ? 'text-error' : 'text-foreground-secondary')}>
        {refreshStatus.message}
      </p>}
      <p className={muted + ' mt-2'}>{t(k + 'sourcesHint')}</p>
      {!!faults.length && <p className="mt-2 text-xs leading-5 text-foreground-secondary">{t(k + 'mixedScope')}</p>}
      <div className="mt-4 divide-y divide-border border-t border-border">
        {rows.map(({ id, matches, experiment, issue, target }) => {
          const review = experiment?.review;
          const title = experiment?.name || matches[0].experimentName || id;
          return <article key={id} aria-label={title} className="min-w-0 space-y-3 py-4 last:pb-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h3 className="flex flex-wrap items-center gap-2">
                  <strong className="break-all">{title}</strong>
                  {experiment && <span className={tag}>{t(k + (target ? 'traceSource' : 'reuseConfiguration'))}</span>}
                </h3>
                {experiment && <p className={muted}>
                  {new Date(experiment.createdAt).toLocaleString(localeTag, { hour12:false })} · {t(k + 'caseCount', { total:experiment.caseCount })}
                </p>}
              </div>
              <Link className={link + ' shrink-0'} href={'/experiments/' + encodeURIComponent(id)} target="_blank" rel="noopener">
                {t(k + 'viewCases')} ↗</Link>
            </div>
            <div className="flex flex-wrap gap-1">{groupFindings(matches).map(({points:[p]}) => <span key={p.id} className={tag + ' break-words'}>{p.title}</span>)}</div>
            {review && <div className={muted + ' break-words'}>
              <p>{t(k + 'evaluators')} · {review.evaluators.map(key => labels[key]?.name ?? key).join(' · ')}</p>
              {!target && <p>{[review.agent, review.host, review.model].filter(Boolean).join(' · ')}</p>}
            </div>}
            {issue ? <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-warning-subtle px-3 py-2">
              <p className="min-w-0 break-words text-xs leading-5 text-warning">{t(k + issue, { model: review?.model ?? '' })}</p>
              {remove && <Button type="button" size="sm" variant="outline" disabled={busy || checking} onClick={() => remove(matches)}>
                {t(k + (matches.length === 1 ? 'removePoint' : 'removePoints'), { count: matches.length })}
              </Button>}
            </div> : target && <TraceExecution target={target} devices={devices} busy={busy || checking}
                change={value => setChoices(previous => new Map(previous).set(id, value))} />}
          </article>;
        })}
      </div>
    </section>
    <form className={box + ' space-y-4 xl:sticky xl:top-0'} onSubmit={event => {
      event.preventDefault();
      if (!valid || busy || checking || !validThreshold) return;
      verify({ ...plan, maxRounds, ...(!legacy && { scoreThreshold }), goal: maxRounds === 1 || !early ? 100 : goal,
        early: maxRounds > 1 && early, patience: maxRounds > 1 ? Math.min(maxRounds,patience) : 0, protect });
    }}>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <h2 className="font-semibold">{t(k + 'settings')}</h2>
        <div className="grid gap-2 font-medium">
          <label htmlFor={roundsId}>{t(k + 'maxRounds')}</label>
          <ChoiceSelect id={roundsId} label={t(k + 'maxRounds')} className="w-full" value={maxRounds}
            disabled={busy} onValueChange={value => setRounds(Number(value))}>
            {Array.from({ length: 10 }, (_, i) => <option key={i} value={i + 1}>{t(k + 'nRounds', { count: i + 1 })}</option>)}
          </ChoiceSelect>
        </div>
        <p className={muted}>{t(k + (maxRounds === 1 ? 'one' : 'multi'))}</p>
        <div className="space-y-1 border-t border-border pt-4">
          {legacy ? <p>{t(k + 'legacyRule')}</p> : <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={thresholdId} className="font-medium">{t(k + 'scoreThreshold')}</label>
              <span className="whitespace-nowrap"><input id={thresholdId} className={field + ' w-20'} type="number"
                min={0} max={100} step={1} required value={threshold} onChange={e => setThreshold(e.target.value)}
                aria-invalid={!validThreshold} aria-describedby={thresholdId + '-hint'} /> / 100</span>
            </div>
            <p id={thresholdId + '-hint'} className={validThreshold ? muted : 'text-xs text-error'}>
              {t(k + (validThreshold ? 'scoreThresholdHint' : 'invalidThreshold'))}
            </p>
          </>}
        </div>
        {maxRounds > 1 && <fieldset className="space-y-3">
          <label className="flex items-center justify-between gap-2">{t(k + 'goal')}
            <span><input className={field + ' w-20'} type="number" min={1} max={100} required disabled={!early} value={goal || ''}
              onChange={e => setGoal(Number(e.target.value))} /> %</span>
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" className={check} checked={early}
            onChange={e => setEarly(e.target.checked)} />{t(k + 'early')}</label>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={patienceId}>{t(k + 'stall')}</label>
            <ChoiceSelect id={patienceId} label={t(k + 'stall')} value={Math.min(patience, maxRounds)}
              disabled={busy} onValueChange={value => setPatience(Number(value))}>
              <option value="0">{t(k + 'off')}</option>
              {Array.from({ length: maxRounds }, (_, i) => <option key={i} value={i + 1}>{t(k + 'nRounds', { count:i + 1 })}</option>)}
            </ChoiceSelect>
          </div>
        </fieldset>}
        <div className="space-y-1 border-t border-border pt-4">
          <label className="flex items-center gap-2"><input type="checkbox" className={check} checked={protect}
            onChange={e => setProtect(e.target.checked)} />{t(k + (legacy ? 'legacyProtect' : 'protect'))}</label>
          <p className={muted}>{t(k + (protect ? (legacy ? 'legacyProtectHint' : 'protectHint') : 'noProtect'))}</p>
        </div>
        {rows.every(row => row.experiment?.caseCount || row.matches[0].team?.caseCount) && <div className="border-t border-border pt-4">
          <div className="flex flex-wrap justify-between gap-2 font-medium">
            <span>{t(k + 'each')}</span><span>{t(k + 'work', { count: rows.length, total })}</span>
          </div>
          <p className={muted + ' mt-2'}>{t(k + 'estimate', { total:maxRounds * total })}</p>
        </div>}
      </fieldset>
      {!valid && <p role="status" className="rounded-md bg-warning-subtle p-3 text-xs leading-5 text-warning">
        {blocked ? t(k + (remove ? 'removeUnavailableHint' : 'restoreUnavailableHint')) : !devices.length ? t(k + 'noDevices')
          : t(k + 'missingTargets', { count:missing.length })}
      </p>}
      <Button type="submit" className="w-full" disabled={busy || checking || !valid || !validThreshold}>
        {t(k + (busy ? 'processing' : resume ? 'reviewNext' : 'startOptimization'))}
      </Button>
      {offline && hasTraces && !devices.length && !rows.some(row => row.issue === 'stale') &&
        <Button type="button" variant="outline" className="w-full" disabled={busy || checking} onClick={offline}>
          {t(k + 'offlineDraft')}
        </Button>}
      <Button type="button" variant="ghost" className="w-full" disabled={busy} onClick={back}>{t(k + 'previous')}</Button>
    </form>
  </div>;
}

function RoundSources({ record, row }: { record: SkillCandidate; row: VerificationRound }) {
  const { t } = useI18n();
  const { points } = record.workflow!;
  return <section className={box}>
    <h3 className="font-semibold">{t(k + 'details', { round:row.round })}</h3>
    <div className="mt-3 max-h-80 divide-y divide-border overflow-auto border-t border-border">
      {row.experiments.map(item => {
        const before = points.find(p => replayablePoint(p) && p.experimentId === item.sourceExperimentId)!;
        const groups = verificationCaseGroups(item);
        const related = record.workflow!.rounds.flatMap(round => round.experiments
          .filter(e => e.sourceExperimentId === item.sourceExperimentId).map(e => e.experimentId));
        return <div key={item.experimentId} className="flex items-start justify-between gap-3 py-3">
          <div className="min-w-0 space-y-1">
            <ExperimentSources id={item.experimentId} name={before.experimentName + ' · v' + record.baseVersion + '.' + row.round} />
            <p className={muted}>{percentage(item.initial, item.total)} → {percentage(item.passed, item.total)} · {t(k + 'change',
              { improved:item.improved, regressed:item.regressed, failed:item.total - item.passed })}</p>
            {groups.map(group => <div key={group.label} className="flex flex-wrap items-baseline gap-2 text-xs text-error">
              {t(k + group.label)}
              {group.ids.map(id => <Link key={id} className="break-all hover:underline"
                href={experimentCaseHref(item.experimentId, id)}>{id}</Link>)}
            </div>)}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-2">
            <Link className={link} href={comparisonHref([item.sourceExperimentId, item.experimentId], true)}
              target="_blank" rel="noopener">{t(k + 'compare')} <span aria-hidden>↗</span></Link>
            {related.length > 1 && <Link className={link} href={comparisonHref([item.sourceExperimentId, ...related], true)}
              target="_blank" rel="noopener">{t(k + 'compareAll')} <span aria-hidden>↗</span></Link>}
          </div>
        </div>;
      })}
    </div>
  </section>;
}

function ManualVerification({ record, busy, download, confirm, retry }: {
  record: SkillCandidate; busy: boolean; download(): void; confirm(): void; retry?: () => void;
}) {
  const { t } = useI18n();
  const [checked, setChecked] = useState(false);
  const interrupted = record.verificationMode !== 'manual';
  return <section className={box + ' space-y-4'}>
    {interrupted && <div role="status" className="space-y-1 rounded-md bg-warning-subtle px-3 py-2 text-warning">
      <p className="font-medium">{t(k + 'platformIncomplete')}</p>
      {record.error && <p className="break-words text-xs">
        {evaluatorFailureMessage(t, record.error.code, localizedServiceError(record.error.code, record.error.message))}
      </p>}
    </div>}
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-48 flex-1">
        <h2 className="font-semibold">{t(k + (interrupted ? 'fallback' : 'manualPending'))}</h2>
        <p className={muted + ' mt-1'}>{t(k + (interrupted ? 'fallbackHint' : 'manualInstructions'), { version:record.candidateVersionLabel })}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {retry && <Button disabled={busy} variant="outline" onClick={retry}>{t(k + 'retryVerification')}</Button>}
        <Button disabled={busy} variant="outline" onClick={download}><Download aria-hidden />{t(k + 'downloadOptimized')}</Button>
      </div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <label className="flex cursor-pointer items-center gap-2">
        <input type="checkbox" className={check} disabled={busy} checked={checked} onChange={e => setChecked(e.target.checked)} />
        {t(k + 'confirmManualCheck')}
      </label>
      <Button disabled={!checked || busy} onClick={confirm}>{t(k + 'confirmManual')}</Button>
    </div>
  </section>;
}

export function VerificationResults({ record, experiments, targets, next, restart, cancel, busy, download, confirm, retry }: {
  experiments: WorkbenchExperiment[]; targets: WorkbenchExperimentCatalog['executionTargets'];
  record: SkillCandidate; next(): void; restart(): void; cancel(): void; busy: boolean;
  download(): void; confirm(): void; retry?: () => void;
}) {
  const { t, localeTag } = useI18n();
  const { rounds, current, settings, bestRound, stop } = record.workflow!;
  const [selected,setSelected] = useState<number>();
  const best = rounds.find(item => item.round === bestRound);
  const row = rounds.find(item => item.round === selected) ?? best ?? rounds.at(-1);
  const running = record.status === 'retesting';
  const manual = manuallyVerified(record);
  const done = manual || record.status === 'retest_passed' || record.status === 'published';
  const active = running && current;
  return <div className="space-y-4">
    {record.canConfirmManually && !done && !running ?
      <ManualVerification record={record} busy={busy} download={download} confirm={confirm} retry={retry} /> :
      <div className="flex flex-wrap items-center justify-between gap-3 border-l-4 border-primary bg-background-secondary px-4 py-3">
      <div role="status">
        {manual ? <>
          <span className="font-medium text-success">{t(k + 'manualVerified')}</span>
          {record.manuallyVerifiedAt && <span className={muted + ' ml-2'}>{new Date(record.manuallyVerifiedAt).toLocaleString(localeTag)}</span>}
          <p className={muted}>{t(k + 'manualReceipt')}</p>
        </> : running ? t(k + 'running',{ round:current?.round ?? rounds.length + 1, max:settings?.maxRounds ?? 1 }) :
          record.status === 'abandoned' ? t(k + 'abandoned') : record.error ? localizedServiceError(record.error.code, record.error.message) :
            (done && best ? t(k + 'winner', { version:record.candidateVersionLabel }) : t(k + 'noWinner'))}
        {stop && <span className={muted + ' ml-2'}>{t(k + 'stop.' + stop)}</span>}
      </div>
      {done ? <div className="flex flex-wrap gap-2">
        {manual && record.status !== 'published' && <Button size="sm" variant="outline" disabled={busy} onClick={download}>
          <Download aria-hidden />{t(k + 'downloadOptimized')}</Button>}
        <Button size="sm" disabled={busy} onClick={next}>{t(k + (record.status === 'published' ? 'receipt' : 'toPublish'))}</Button>
      </div>
        : running ? <Button size="sm" variant="outline" disabled={busy} onClick={cancel}>{t(k + 'cancel')}</Button>
          : <div className="flex flex-wrap gap-2">
            {retry && <Button size="sm" variant="outline" disabled={busy} onClick={retry}>{t(k + 'retryVerification')}</Button>}
            <Button size="sm" variant="outline" onClick={restart}>{t(k + 'restart')}</Button>
          </div>}
    </div>}
    {current && <div className={box}>
      <p>{t(k + (active ? 'inProgress' : 'incomplete'), { round:current.round })}</p>
      {current.ids.map((id,index) => {
        const sourceId = settings?.sources[index];
        const source = experiments.find(item => item.id === sourceId);
        const title = source?.name || record.workflow!.points.find(p => replayablePoint(p) && p.experimentId === sourceId)?.experimentName;
        const outcome = experiments.find(item => item.id === id)?.status;
        const issue = outcome === 'failed' && record.error?.code === 'EXPERIMENT_DEVICE_TARGET_UNAVAILABLE'
          ? sourceConfigurationIssue(source, targets) : undefined;
        return <div key={id} className="mt-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ExperimentSources id={id} name={title || id} />
            {outcome === 'completed' && <span className="text-xs text-success">{t(k + 'replayCompleted')}</span>}
            {outcome === 'failed' && <span className="text-xs text-error">{t(k + 'replayFailed')}</span>}
            {outcome === 'cancelled' && <span className={muted}>{t(k + 'replayCancelled')}</span>}
          </div>
          {issue && <p className="break-words text-xs text-error">
            {t(k + issue, { model: source?.review?.model ?? '' })}
          </p>}
        </div>;
      })}
    </div>}
    {!!row && <><section className={box}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">{t(k + (manual || record.canConfirmManually ? 'previousResults' : 'results'))}</h2>
        <p className={muted}>{settings?.scoreThreshold === undefined ? t(k + 'scoreHint', { total:row.total }) :
          t(k + 'thresholdResult', { total:row.total, score:settings.scoreThreshold })}</p>
      </div>
      <div className="my-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        {[[t(k + 'rate'), passRate(best ?? row)], [t(k + 'completed'), rounds.length + ' / ' + settings?.maxRounds],
          [t(k + 'better'), (best ?? row).improved], [t(k + 'worse'), (best ?? row).regressed]].map(([label,value]) =>
          <div key={label} className="border-l border-border px-4 first:border-none first:pl-0">
            <p className={muted}>{label}</p><strong className="text-xl tabular-nums">{value}</strong>
          </div>)}
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left text-xs">
          <thead className="bg-background-secondary"><tr>{['round','draft','summary','rateSingle','wins','outcome','action'].map(v =>
            <th key={v} className="whitespace-nowrap px-3 py-3 font-medium">{t(k + v)}</th>)}</tr></thead>
          <tbody>{rounds.map(r => <tr key={r.round} className={'border-t border-border ' + (r === row ? 'bg-primary-subtle' : '')}>
            <td className="p-3">{r.round}</td><td className="p-3">v{record.baseVersion}.{r.round}</td>
            <td className="min-w-44 p-3 break-words">{r.summary}</td>
            <td className="p-3">{percentage(r.passed,r.total)}</td><td className="p-3">{r.improved} / {r.regressed}</td>
            <td className="min-w-28 p-3">
              {settings?.protect && !!r.protectedDrops ?
                <span className="text-error">{t(k + 'protectionBlocked', { count:r.protectedDrops })}</span> :
                <span className={r === best ? 'text-success' : r.regressed ? 'text-error' : muted}>
                  {t(k + (r === best ? 'best' : r.regressed ? 'regressed' : r.improved ? 'improved' : 'flat'))}
                </span>}
            </td>
            <td className="whitespace-nowrap p-3"><button type="button" aria-pressed={r === row} className={link}
              onClick={() => setSelected(r.round)}>{t(k + (r === row ? 'selected' : 'view'))}</button></td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>
    <RoundSources row={row} record={record} /></>}
  </div>;
}

export function PublishResult({ record, busy, publish }: {
  record: SkillCandidate; busy: boolean; publish(): void;
}) {
  const { t } = useI18n();
  const { rounds, bestRound, points } = record.workflow!;
  const manual = manuallyVerified(record);
  const winner = manual ? undefined : rounds.find(item => item.round === bestRound);
  const published = record.status === 'published';
  if (!winner && !manual) return null;
  return <div className="space-y-4">
    <section className={box + ' space-y-3'}>
      <h2 className="font-semibold">{published ? t(k + 'published', { version:record.publishedVersion ?? '-' }) : t(k + 'confirm')}</h2>
      <p>{record.candidateVersionLabel} · {winner ? t(k + 'platformVerified') + ' · ' + passRate(winner) : t(k + 'manualVerified')} · {record.summary}</p>
      {winner && record.workflow?.settings && <SettingsSummary settings={record.workflow.settings} />}
      {manual && <p className={muted}>{t(k + 'manualReceipt')}</p>}
      {winner && winner.total !== winner.passed && <p className="rounded-md bg-warning-subtle p-3 text-warning">
        {t(k + 'stillFailed',{ count:winner.total - winner.passed })}</p>}
      <div className="max-h-72 divide-y divide-border overflow-auto border-t border-border">
        {groupFindings(points).map(group => {
          const related = winner?.experiments.flatMap(row => group.points.filter(p => replayablePoint(p) && p.experimentId === row.sourceExperimentId)
            .flatMap(p => p.caseIds.map(id => row.failedCaseIds ? !row.failedCaseIds.includes(id) : undefined))) ?? [];
          return <div key={group.key} className="flex flex-wrap justify-between gap-2 py-3">
            <div className="min-w-0 space-y-2 break-words">
              <h3 className="font-medium">{group.points[0].title}</h3>
              {group.points[0].change !== group.points[0].title && <p className={muted}>{group.points[0].change}</p>}
              {group.points.map(p => <FindingSource key={p.id} point={p} />)}
            </div>
            {related.length > 0 && related.every(v => v !== undefined) && <span className={tag}>{t(k + 'pointRate',
              { passed:related.filter(Boolean).length, total:related.length })}</span>}
          </div>;
        })}
      </div>
      {!!record.diff?.length && <CandidateDiffPreview files={record.diff} />}
    </section>
    {winner && <RoundSources row={winner} record={record} />}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className={muted}>{t(k + (manual ? 'manualPublishHint' : 'publishHint'))}</p>
      {!published && <Button disabled={busy || (!manual && record.status !== 'retest_passed')} onClick={publish}>
        {t(k + (busy ? 'processing' : 'publish'))}</Button>}
    </div>
  </div>;
}

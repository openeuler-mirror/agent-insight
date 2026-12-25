/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Input } from '@/components/shared/ui/input';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import type { EvaluatorDescriptor, EvaluatorRef, EvaluatorRunSettings } from '@/lib/api/modules/evaluation/evaluation';
import {
  conflictsWithSelectedCompletion, evaluatorSelectionIssue,
  requiresExperimentToolCatalog, sameEvaluator, selectedEvaluatorIssue, type ExperimentEvaluatorContext, type ExperimentEvaluatorIssue,
} from '@/lib/modules/evaluation/experiment-evaluator-selection';
import { evaluationGroup, evaluationGroups, type EvaluationGroup } from '@/lib/modules/evaluation/experiment-flow';
import { sectionTitle, sidePane, splitPane } from './ExperimentFlow';
import { evaluatorLabels } from './EvaluatorCatalog';
import { CheckMark } from './ExperimentStepper';
import { evaluationPublicText } from '@/lib/shared/evaluation-public-text';
import { presetMetadata } from './PresetEvaluatorPresentation';

const sources = ['all', 'preset', 'custom', 'benchmark'] as const;
type Source = typeof sources[number];
const pageSize = 9;
const settingsCopy = 'evaluation.evaluatorRunSettings.';
const textMatchers = new Set(['preset-text-exact-match', 'preset-text-entity-f1', 'preset-similarity-text']);

export type AttemptSettings = Pick<EvaluatorRunSettings, 'timeoutSeconds' | 'maxRetries'>;
export const supportsAttempts = (card: EvaluatorDescriptor) => card.source === 'custom' || presetMetadata(card.key)?.type === 'llm';

export function selectedRunOverrides(selected: readonly EvaluatorRef[], catalog: readonly EvaluatorDescriptor[],
  overrides: readonly EvaluatorRunSettings[]): EvaluatorRunSettings[] {
  return selected.flatMap(ref => {
    const card = catalog.find(item => sameEvaluator(item, ref));
    const saved = overrides.find(item => sameEvaluator(item, ref));
    const attempts = card && supportsAttempts(card);
    const timeoutSeconds = attempts ? saved?.timeoutSeconds : undefined;
    const maxRetries = attempts ? saved?.maxRetries : undefined;
    const matching = saved?.matching;
    return timeoutSeconds === undefined && maxRetries === undefined && !matching ? [] :
      [{ ...ref, timeoutSeconds, maxRetries, matching }];
  });
}

function AttemptFields({ value, onChange }: { value?: AttemptSettings; onChange: (change: AttemptSettings) => void }) {
  const { t } = useI18n();
  return <div className="grid gap-2 sm:grid-cols-2">
    {(['timeoutSeconds', 'maxRetries'] as const).map(key => <label key={key} className="grid gap-1 text-xs">
      {t(settingsCopy + key)}
      <Input type="number" min={key === 'timeoutSeconds' ? 30 : 0} max={key === 'timeoutSeconds' ? 3600 : 3}
        step={1} placeholder={t(settingsCopy + 'default')} value={value?.[key] ?? ''}
        onChange={event => onChange({ [key]: event.target.value === '' ? undefined : Number(event.target.value) })} />
    </label>)}
  </div>;
}

export function ExperimentEvaluatorSettings({ selected, evaluators, value, onChange, uniform, onUniform }: {
  uniform?: AttemptSettings;
  onUniform: (uniform?: AttemptSettings) => void;
  selected: readonly EvaluatorRef[];
  evaluators: readonly EvaluatorDescriptor[];
  value: readonly EvaluatorRunSettings[];
  onChange: (settings: EvaluatorRunSettings[]) => void;
}) {
  const { t } = useI18n();
  const labels = evaluatorLabels(t);
  const cards = selected.flatMap(reference => evaluators.filter(item => sameEvaluator(item, reference)));
  const panel = useRef<HTMLDetailsElement>(null);
  const shared = Boolean(uniform);
  // The wizard scrolls inside a fixed-height pane. Reveal new fields without moving the user's focus.
  function revealSettings() {
    if (panel.current?.open) panel.current.scrollIntoView({ block: 'nearest' });
  }
  useLayoutEffect(() => {
    if (shared) revealSettings();
  }, [shared]);
  if (!cards.length) return null;
  return <details ref={panel} onToggle={revealSettings} className="scroll-mb-[13px] rounded-lg border border-border p-3">
    <summary className="cursor-pointer text-sm font-semibold">{t(settingsCopy + 'title')}</summary>
    <p className="mt-2 text-xs text-foreground-muted">{t(settingsCopy + 'description')}</p>
    {cards.some(supportsAttempts) && <fieldset className="mt-3 space-y-2 text-sm">
      <label className="mr-4"><input type="radio" name="attempt-policy" checked={!uniform}
        onChange={() => onUniform(undefined)} /> {t(settingsCopy + 'system')}</label>
      <label><input type="radio" name="attempt-policy" checked={shared}
        onChange={() => onUniform({ timeoutSeconds: 600, maxRetries: 2 })} /> {t(settingsCopy + 'uniform')}</label>
      {uniform && <AttemptFields value={uniform} onChange={change => onUniform({ ...uniform, ...change })} />}
    </fieldset>}
    {cards.map(card => {
      const settings = value.find(item => sameEvaluator(item, card));
      const update = (change: Partial<EvaluatorRunSettings>) => onChange([
        ...value.filter(item => !sameEvaluator(item, card)), { key: card.key, version: card.version, ...settings, ...change },
      ]);
      const matching = settings?.matching ?? {};
      const match = (key: string, option: boolean | string | number) => update({ matching: { ...matching, [key]: option } });
      const similarity = card.key === 'preset-similarity-text';
      const entity = card.key === 'preset-text-entity-f1';
      const settingName = card.name ?? labels[card.key]?.name ?? card.key;
      return <fieldset key={card.key + '@' + card.version} className="mt-3 space-y-2 rounded-md border border-border p-2.5">
        <legend className="px-1 text-xs font-semibold">{settingName}</legend>
        {supportsAttempts(card) ? <AttemptFields value={{
          timeoutSeconds: settings?.timeoutSeconds ?? uniform?.timeoutSeconds,
          maxRetries: settings?.maxRetries ?? uniform?.maxRetries,
        }} onChange={update} /> : <p className="text-xs text-foreground-muted">{t(settingsCopy + 'codeOnly')}</p>}
        {textMatchers.has(card.key) && <div className="flex flex-wrap items-center gap-3 text-xs">
          {!similarity && ['caseSensitive', 'whitespaceNormalization', 'widthNormalization', ...(!entity ? ['punctuationInsensitive'] : [])].map(key =>
            <label key={key} className="flex items-center gap-1.5"><input type="checkbox"
              checked={Boolean(matching[key] ?? (key === 'caseSensitive'))} onChange={event => match(key, event.target.checked)} />
              {t(settingsCopy + key)}
            </label>)}
          {!similarity && <label>{t(settingsCopy + (entity ? 'matchMode' : 'multiCandidateScoring'))}
            <ChoiceSelect label={t(settingsCopy + (entity ? 'matchMode' : 'multiCandidateScoring'))} className="ml-1 h-8 min-w-28 text-xs"
              value={String(entity ? matching.matchMode ?? 'exact' : matching.multiCandidateScoring ?? 'any')}
              onValueChange={nextValue => match(entity ? 'matchMode' : 'multiCandidateScoring', nextValue)}>
              {(entity ? ['exact', 'fuzzy', 'substring'] : ['any', 'fraction']).map(mode =>
                <option key={mode} value={mode}>{t(settingsCopy + mode)}</option>)}
            </ChoiceSelect>
          </label>}
          {(similarity || matching.matchMode === 'fuzzy') && <label className="flex items-center gap-1">
            {t(settingsCopy + (similarity ? 'threshold' : 'fuzzyThreshold'))}
            <Input type="number" min={0} max={100} step={1} className="w-20"
              value={Number(similarity ? matching.threshold ?? 80 : matching.fuzzyThreshold ?? 1)}
              onChange={event => match(similarity ? 'threshold' : 'fuzzyThreshold', Number(event.target.value))} />
          </label>}
        </div>}
        {settings && <Button type="button" variant="outline" size="sm"
          onClick={() => onChange(value.filter(item => !sameEvaluator(item, card)))}>{t(settingsCopy + (uniform && supportsAttempts(card) ? 'resetUniform' : 'reset'))}</Button>}
      </fieldset>;
    })}
  </details>;
}

function evaluatorSource(key: string): Exclude<Source, 'all'> {
  return key.startsWith('custom:') || key.startsWith('custom-') ? 'custom' : 'preset';
}

function issueText(t: Translate, issue: ExperimentEvaluatorIssue) {
  return t('evaluation.experimentParity.gate.' + issue.code, { missing: issue.missing ?? 0, total: issue.total ?? 0 });
}

export function ExperimentEvaluatorPicker({ evaluators, selected, summary, context, official, names, onChange, grouped, onNew, initialSearch }: {
  evaluators: readonly EvaluatorDescriptor[];
  selected: readonly EvaluatorRef[];
  summary: readonly [string, string][];
  grouped?: boolean;
  onNew?(): void;
  initialSearch?: string;
  context?: ExperimentEvaluatorContext;
  official?: EvaluatorDescriptor & { name: string; description?: string };
  names?: ReadonlyMap<string, string>;
  onChange: (refs: EvaluatorRef[]) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState(initialSearch ?? '');
  const [source, setSource] = useState<Source>('all');
  const [group, setGroup] = useState<EvaluationGroup>();
  const k = 'evaluation.flow.';
  const [page, setPage] = useState(1);
  const labels = evaluatorLabels(t);
  const isOfficial = (reference: EvaluatorRef) => Boolean(official && sameEvaluator(reference, official));
  const descriptorOf = (reference: EvaluatorRef) => evaluators.find(item => sameEvaluator(item, reference));
  const sourceOf = (reference: EvaluatorRef) => isOfficial(reference) ? 'benchmark'
    : descriptorOf(reference)?.source ?? (names?.has(reference.key) ? 'custom' : evaluatorSource(reference.key));
  const nameOf = (reference: EvaluatorRef) => evaluationPublicText(official && isOfficial(reference)
    ? official.name : names?.get(reference.key) ?? descriptorOf(reference)?.name ?? labels[reference.key]?.name ?? reference.key);
  const search = query.trim().toLocaleLowerCase();
  const unavailable = selected.filter(reference => !evaluators.some(item => sameEvaluator(item, reference)));
  const cards: { card: EvaluatorDescriptor; issue?: ExperimentEvaluatorIssue }[] = [
    ...(official ? [{ card: official }] : []),
    ...evaluators.map(card => ({ card, issue: context && evaluatorSelectionIssue(card, context) })),
    ...unavailable.map(reference => ({ card: { ...reference, required: [] }, issue: { code: 'versionUnavailable' as const } })),
  ];
  const groupOf = (card: EvaluatorRef) => evaluationGroup(card.key, sourceOf(card));
  const groups = evaluationGroups.filter(group => cards.some(({ card }) => groupOf(card) === group));
  const active = group && groups.includes(group) ? group : official ? 'official' : (selected[0] && groupOf(selected[0])) || groups[0];
  const filtered = cards.filter(({ card }) => {
    if (grouped && !search && groupOf(card) !== active) return false;
    const copy = labels[card.key];
    return (source === 'all' || source === sourceOf(card)) &&
      [card.key, nameOf(card), isOfficial(card) ? official?.description : card.description ?? copy?.description].some(text => text?.toLocaleLowerCase().includes(search));
  });
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const visible = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const selectedCount = t('evaluation.experimentParity.selectedEvaluators', { count: selected.length + (official ? 1 : 0) });
  const selectionIssue = context && selectedEvaluatorIssue(evaluators, selected, context);

  function remove(reference: EvaluatorRef) {
    onChange(selected.filter(item => !sameEvaluator(item, reference)));
  }

  return <div className={grouped ? splitPane : undefined}>
    {grouped && <aside className={sidePane}>
      <h2 className={sectionTitle}>{t(k + 'group')}</h2>
      {groups.map(id => {
        const length = cards.filter(({card}) => groupOf(card) === id).length;
        const count = selected.filter(item => groupOf(item) === id).length + (id === 'official' ? 1 : 0);
        const highlight = !search && active === id;
        return <button key={id} type="button" aria-pressed={highlight} onClick={() => { setGroup(id); setQuery(''); setPage(1); }}
          className={'block w-full rounded-lg border p-3 text-left text-xs ' + (highlight ? 'border-primary bg-primary-subtle' : 'border-border hover:bg-background-secondary')}>
          <span className="flex items-center justify-between gap-2 font-semibold">{t(k + (id === 'reliability' ? 'reliabilityGroup' : id))}
            <span className={count ? 'text-primary' : 'text-foreground-muted'}>{count} / {length}</span></span>
          <span className="mt-1 block text-[11px] leading-relaxed text-foreground-muted">{t(k + id + 'Help')}</span>
        </button>;
      })}
    </aside>}
    <section className="min-w-0">
    {grouped ? <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h2 className={sectionTitle}>{t(k + 'metrics')}</h2>
      {onNew && <Button size="sm" type="button" variant="outline" onClick={onNew}>+ {t(k + 'newEvaluator')}</Button>}
    </div> : <><h2 className="mb-1 text-sm font-extrabold">{t('evaluation.experimentWizard.evaluators')}</h2>
    <p className="mb-3 text-xs text-foreground-muted">
      {t(official ? 'evaluation.experimentParity.fixedEvaluatorHelp' : 'evaluation.experimentParity.evaluatorHelp')}
    </p>
    <dl className="mb-3.5 grid gap-px overflow-hidden rounded-[10px] border border-border bg-border"
      style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' }}>
      {summary.map(([label, value]) => <div key={label} className="bg-background-secondary px-3 py-2.5">
        <dt className="mb-[3px] text-[10px] text-foreground-muted">{label}</dt>
        <dd className="max-h-[180px] overflow-auto text-xs font-bold wrap-anywhere">{value}</dd>
      </div>)}
    </dl>
    <p className="mb-3 text-xs leading-relaxed text-foreground-secondary">{t('evaluation.experimentParity.evaluatorRequirements')}</p></>}
    <div className="mb-3 flex flex-wrap items-center gap-3">
      <Input className="max-w-sm" type="search" aria-label={t('evaluation.experimentParity.searchEvaluators')}
        placeholder={t('evaluation.experimentParity.searchEvaluators')} value={query}
        onChange={event => { setQuery(event.target.value); setPage(1); }} />
      {!grouped && <label className="flex items-center gap-2 text-xs">
        {t('evaluation.experimentParity.evaluatorSource')}
        <ChoiceSelect label={t('evaluation.experimentParity.evaluatorSource')} value={source} className="h-8 min-w-28 text-xs"
          onValueChange={nextValue => { setSource(nextValue as Source); setPage(1); }}>
          {sources.filter(value => value !== 'benchmark' || official).map(value =>
            <option key={value} value={value}>{t('evaluation.experimentParity.source.' + value)}</option>)}
        </ChoiceSelect>
      </label>}
      <span aria-live="polite" className="ml-auto text-xs text-foreground-muted">{selectedCount}</span>
    </div>
    {selected.length > 0 && <ul aria-label={selectedCount} className="mb-3 flex flex-wrap gap-1.5">
      {selected.map(item => {
        const name = nameOf(item);
        const unregistered = unavailable.some(reference => sameEvaluator(item, reference));
        const title = unregistered ? name + ' · v' + item.version : name;
        return <li key={item.key + '@' + item.version}>
          <button type="button" className="rounded-md border border-primary-border bg-primary-subtle px-2 py-1 text-xs text-primary"
            aria-label={t('evaluation.experimentParity.removeEvaluator', { name: title })} onClick={() => remove(item)}>
            {title} <span aria-hidden="true">×</span>
          </button>
        </li>;
      })}
    </ul>}
    {selectionIssue && <p role="status" className="mb-3 text-xs text-warning">{issueText(t, selectionIssue)}</p>}
    {!filtered.length && <p className="py-4 text-sm text-foreground-muted">{t('evaluation.evaluatorLibrary.noMatches')}</p>}
    <div className="grid gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, max(242px, 31%)), 1fr))' }}>
      {visible.map(({ card, issue }) => {
        const fixed = isOfficial(card);
        const checked = fixed || selected.some(ref => sameEvaluator(ref, card));
        const name = nameOf(card);
        const metadata = card.version === '1.0.0' ? presetMetadata(card.key) : undefined;
        const trajectory = metadata ? metadata.target === 'trajectory' : card.required.includes('trajectory');
        const incompatible = context && conflictsWithSelectedCompletion(card.key, selected);
        const reason = fixed ? t('evaluation.experimentParity.officialEvaluatorFixed')
          : issue ? issueText(t, issue)
          : incompatible ? issueText(t, { code: 'conflictingCompletion' })
          : !context && !checked && selected.length >= 100
            ? issueText(t, { code: 'selectionLimit', total: 100 })
          : undefined;
        const disabled = fixed || !checked && Boolean(reason);
        const tags = [
          fixed ? t('evaluation.flow.requiredMetric') : t('evaluation.experimentParity.source.' + sourceOf(card)),
          ...(metadata ? [t(metadata.type === 'llm' ? 'evaluation.evaluatorLibrary.judge' : 'evaluation.presetParity.code')] : []),
          t('evaluation.evaluatorLibrary.' + (trajectory ? 'trajectory' : 'result')),
          ...(card.required.includes('reference') ? [t('evaluation.evaluatorLibrary.reference')] : []),
          ...(requiresExperimentToolCatalog(card.key) ? [t('evaluation.evaluatorLibrary.toolCatalog')] : []),
        ];
        return <button type="button" key={card.key + '@' + card.version} aria-pressed={checked}
          title={reason} disabled={disabled}
          onClick={() => checked ? remove(card) : onChange([...selected, { key: card.key, version: card.version }])}
          className={'rounded-[11px] border px-[15px] py-[13px] text-left transition-colors focus-visible:ring-2 focus-visible:ring-primary' +
            (fixed ? '' : ' disabled:cursor-not-allowed disabled:opacity-55')}
          style={{ background: checked ? 'var(--primary-subtle)' : 'var(--card-bg)',
            borderColor: checked ? 'var(--primary)' : 'var(--border)',
            boxShadow: checked ? '0 8px 24px var(--shadow-primary)' : 'none' }}>
          {reason && context?.mode === 'comparison' && <span className="mb-2 block rounded-md border border-warning bg-warning-subtle px-2.5 py-1.5 text-[11px] text-warning">
            {reason}
          </span>}
          <span className="flex items-center gap-2">
            <span className={'min-w-0 flex-1 truncate text-[13px] font-extrabold ' + (checked ? 'text-primary' : 'text-foreground')}>{name}</span>
            <span aria-hidden="true" className={'grid size-[15px] shrink-0 place-items-center rounded-[4px] border-[1.5px] ' +
              (checked ? 'border-primary bg-primary text-primary-foreground' : 'border-border-dark')}>
              {checked && <CheckMark size={10} />}
            </span>
          </span>
          <span className="mt-[5px] line-clamp-2 min-h-[33px] text-[11px] leading-normal text-foreground-muted">
            {fixed ? official?.description ?? reason : card.description || labels[card.key]?.description || name}
          </span>
          <span className="mt-2 flex flex-wrap gap-[5px]">
            {tags.map(tag => <span key={tag} className="rounded-md bg-background-secondary px-2 py-0.5 text-[10.5px] font-semibold text-foreground-secondary">{tag}</span>)}
          </span>
          {reason && (!fixed || official?.description) && context?.mode !== 'comparison' &&
            <span className="mt-2 block text-[11px] text-foreground-secondary">{reason}</span>}
        </button>;
      })}
    </div>
    {pageCount > 1 && <nav aria-label={t('evaluation.evaluatorLibrary.pagination')} className="mt-3 flex flex-wrap items-center gap-3 text-xs">
      <span className="text-foreground-muted">{t('evaluation.experimentParity.evaluatorTotal', { total: filtered.length })}</span>
      <div className="ml-auto flex items-center gap-3">
        <Button type="button" variant="outline" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>
          {t('evaluation.benchmarkResultView.previousPage')}
        </Button>
        <span aria-live="polite">{t('evaluation.evaluatorLibrary.page', { page: currentPage, pages: pageCount })}</span>
        <Button type="button" variant="outline" size="sm" disabled={currentPage >= pageCount} onClick={() => setPage(currentPage + 1)}>
          {t('evaluation.benchmarkResultView.nextPage')}
        </Button>
      </div>
    </nav>}
    </section>
  </div>;
}

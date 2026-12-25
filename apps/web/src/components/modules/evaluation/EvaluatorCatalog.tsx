'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { EmptyState } from '@/components/shared/feedback/EmptyState';
import { Input } from '@/components/shared/ui/input';
import { createEvaluationClient, type EvaluatorDescriptor } from '@/lib/api/modules/evaluation/evaluation';
import { createModelConfigClient, type ModelSummary } from '@/lib/api/modules/foundation/model-config/model-config';
import { ApiRequestError, errorMessage } from '@/lib/shared/errors/api-request';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import { EVALUATORS_PER_PAGE, EvaluatorPagination } from './EvaluatorPagination';
import { PresetEvaluatorModal, presetLabels, presetMetadata } from './PresetEvaluatorPresentation';
import styles from './EvaluatorCatalog.module.css';

const api = createEvaluationClient();
const models = createModelConfigClient();
export const evaluatorLabels = (t: Translate): Record<string, { name: string; description: string }> => ({
  ...presetLabels(t),
  'preset-team-valid-ids': { name: t('team.f1'), description: t('team.f1Desc') },
  'preset-team-checks': { name: t('team.checks'), description: t('team.checkDesc') },
  'preset-text-rouge': { name: t('evaluation.evaluatorCatalog.rouge'), description: t('evaluation.evaluatorCatalog.measureWordAndSequenceOverlapBetween') },
  'preset-text-exact-match': { name: t('evaluation.evaluatorCatalog.exactMatch'), description: t('evaluation.evaluatorCatalog.checkWhetherTheFinalOutputMatches') },
  'preset-text-entity-f1': { name: t('evaluation.evaluatorCatalog.entityF1Match'), description: t('evaluation.evaluatorCatalog.matchEntitiesOneToOneBetween') },
});

const groups = ['type', 'target', 'objective', 'tags'] as const;
type Group = typeof groups[number];
type Filters = Record<Group, string[]>;
const emptyFilters: Filters = { type: [], target: [], objective: [], tags: [] };
const runtimePresets = new Set(['preset-agent-task-completion', 'preset-agent-trace-quality']);
const orderedOptions: Partial<Record<Group, readonly string[]>> = {
  type: ['llm', 'code'], tags: ['judge', 'benchmark', 'result', 'trajectory', 'reference'],
};
const catalogRequired = new Set(['preset-agent-tool-selection', 'preset-agent-tool-utilization']);

function metadataFor(item: EvaluatorDescriptor) {
  return item.version === '1.0.0' ? presetMetadata(item.key) : undefined;
}

function evaluatorFilters(item: EvaluatorDescriptor): Filters {
  const metadata = metadataFor(item);
  const target = metadata?.target ?? (item.required.includes('trajectory') ? 'trajectory' : 'result');
  const referenceRequired = item.required.includes('reference');
  return {
    type: item.benchmarkDataset ? ['code'] : metadata ? [metadata.type] : [],
    target: [target],
    objective: metadata ? [...metadata.objectives] : [],
    tags: [
      ...(metadata?.type === 'llm' ? ['judge'] : []),
      ...(item.key.startsWith('benchmark:') ? ['benchmark'] : []),
      target === 'trajectory' ? 'trajectory' : 'result',
      ...(referenceRequired ? ['reference'] : []),
      ...(catalogRequired.has(item.key) ? ['toolCatalog'] : []),
    ],
  };
}

function filterLabel(t: Translate, group: Group, value: string) {
  if (group === 'type') return value === 'llm' ? 'LLM' : 'Code';
  if (group === 'target') return t('evaluation.evaluatorLibrary.target' + value[0].toUpperCase() + value.slice(1));
  return t((group === 'tags' ? 'evaluation.evaluatorLibrary.' : 'evaluation.presetParity.') + value);
}

function FilterGroup({ title, values, selected, toggle, label }: {
  title: string;
  values: readonly string[];
  selected: readonly string[];
  toggle: (value: string) => void;
  label: (value: string) => string;
}) {
  if (!values.length) return null;
  return <section className="mb-[18px]">
    <h4 className="mb-[9px] text-xs text-foreground-secondary">{title}</h4>
    <div className="flex flex-wrap gap-2">
      {values.map(value => <button type="button" key={value} aria-pressed={selected.includes(value)}
        className="min-h-[34px] rounded-lg border border-border bg-background px-4 text-[12.5px] text-foreground-secondary aria-pressed:border-primary-border aria-pressed:bg-primary-subtle aria-pressed:text-primary"
        onClick={() => toggle(value)}>{label(value)}</button>)}
    </div>
  </section>;
}

function PresetCard({ entry, name, description, model, open, t }: {
  entry: EvaluatorDescriptor;
  name: string;
  description?: string;
  model: ModelSummary | null | undefined;
  open: () => void;
  t: Translate;
}) {
  const metadata = metadataFor(entry);
  const filters = evaluatorFilters(entry);
  const benchmark = entry.key.startsWith('benchmark:');

  return <li className="ai-card relative flex min-h-44 flex-col gap-3 p-4 focus-within:border-primary">
    <div className="flex items-start justify-between gap-2.5">
      <div className="min-w-0">
        <h3 className="text-[15.5px] font-semibold leading-snug"><button type="button"
          className="cursor-pointer text-left hover:text-primary after:absolute after:inset-0" onClick={open}>{name}</button></h3>
        {description && <p className="mt-2 text-[12.5px] leading-relaxed text-foreground-secondary">{description}</p>}
        <p className="mt-1 text-[11px] text-foreground-muted">{t('evaluation.evaluatorLibrary.inspectHint')}</p>
      </div>
      {metadata && <span className={'ai-badge h-[22px] shrink-0 whitespace-nowrap ' + (metadata.type === 'code' ? 'ai-badge-b' : 'ai-badge-gr')}>
        {filterLabel(t, 'type', metadata.type)}
      </span>}
    </div>
    <div className="flex flex-wrap gap-1.5">
      <span className="rounded border border-primary-border bg-primary-subtle px-[7px] py-0.5 text-[11px] text-primary">
        {t('evaluation.evaluatorLibrary.presetTab')}
      </span>
      {metadata?.type === 'code' && <span className="rounded border border-primary-border bg-primary-subtle px-[7px] py-0.5 text-[11px] text-primary">
        {t('evaluation.presetParity.code')}
      </span>}
      {filters.tags.map(tag => <span key={tag} className="rounded border border-primary-border bg-primary-subtle px-[7px] py-0.5 text-[11px] text-primary">
        {filterLabel(t, 'tags', tag)}
      </span>)}
      {metadata?.scenarios.map(scenario => <span key={scenario} className="rounded bg-background-tertiary px-[7px] py-0.5 text-[11px] text-foreground-secondary">
        {t('evaluation.evaluatorLibrary.scenario.' + scenario)}
      </span>)}
    </div>
    {metadata && <dl className="mt-auto rounded-[7px] border border-border bg-background-secondary p-2">
      <dt className="mb-[3px] text-[11px] text-foreground-muted">{t('evaluation.evaluatorLibrary.scoreRange')}</dt>
      <dd className="text-[12.5px] font-medium">0–100</dd>
    </dl>}
    {runtimePresets.has(entry.key) && model !== undefined && <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-background-secondary px-2 py-1.5 text-[11px]">
      <span className="text-foreground-muted">{t('evaluation.evaluatorLibrary.runtimeModel')}</span>
      {model ? <>
        <span className="font-semibold">{model.name}</span>
        {model.model && <span className="font-mono text-foreground-muted">{model.model}</span>}
        <span className="text-foreground-muted">{t('evaluation.evaluatorLibrary.defaultModel')}</span>
      </> : <span className="font-medium text-error">{t('platform.modelConfiguration.unconfigured')}</span>}
      <Link href="/modelconfig" className="ai-btn-s relative z-10 ml-auto">
        {t(model ? 'evaluation.evaluatorLibrary.changeModel' : 'evaluation.evaluatorLibrary.configureModel')}
      </Link>
    </div>}
    {(metadata || benchmark) && <span className={'ai-badge self-start ' + (benchmark ? 'ai-badge-b' : 'ai-badge-g')}>
      {t(benchmark ? 'evaluation.evaluatorLibrary.connected' : 'evaluation.evaluatorLibrary.ready')}
    </span>}
  </li>;
}

export function EvaluatorCatalog({ projectId, refreshVersion = 0 }: { projectId: string; refreshVersion?: number }) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Filters>(emptyFilters);
  const [inspected, setInspected] = useState<EvaluatorDescriptor>();
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ projectId: string } & ({ items: EvaluatorDescriptor[] } | { error: unknown })>();
  const [model, setModel] = useState<{ projectId: string; active: ModelSummary | null }>();
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const request = new AbortController();
    setPage(1);
    if (list.current) list.current.scrollTop = 0;
    api.listEvaluators(projectId, request.signal, true).then(
      response => { if (!request.signal.aborted) setResult({ projectId, items: response.items }); },
      error => { if (!request.signal.aborted) setResult({ projectId, error }); },
    );
    models.getSettings(projectId, request.signal).then(settings => {
      if (!request.signal.aborted) setModel({ projectId, active: settings.configs.find(config => config.id === settings.activeConfigId) ?? null });
    }, () => { if (!request.signal.aborted) setModel(undefined); });
    return () => request.abort();
  }, [projectId, refreshVersion]);

  function goToPage(next: number) {
    setPage(next);
    if (list.current) list.current.scrollTop = 0;
  }

  if (!result || result.projectId !== projectId) return <p role="status" className="py-4 text-sm text-foreground-muted">{t('evaluation.evaluatorCatalog.loadingEvaluators')}</p>;
  if ('error' in result) return (
    <div role="alert" className="mt-4 space-y-2 rounded-md border border-border p-4">
      <p className="text-sm text-error">{errorMessage(result.error)}</p>
      {result.error instanceof ApiRequestError && result.error.status === 401 &&
        <Link href="/login" className="text-sm text-primary hover:underline">{t('evaluation.evaluatorCatalog.connectToProject')}</Link>}
    </div>
  );
  const localized = evaluatorLabels(t);
  const evaluatorName = (item: EvaluatorDescriptor) => item.benchmarkDataset
    ? t('evaluation.experimentDataset.evaluatorName', { name: item.benchmarkDataset.name }) : localized[item.key]?.name ?? item.key;
  const evaluatorDescription = (item: EvaluatorDescriptor) => item.benchmarkDataset
    ? t('evaluation.experimentDataset.evaluatorDescription') : localized[item.key]?.description;
  const search = query.trim().toLocaleLowerCase();
  const facets = result.items.map(item => ({ item, filters: evaluatorFilters(item) }));
  const visible = facets.filter(({ item, filters }) => {
    const metadata = metadataFor(item);
    const description = evaluatorDescription(item);
    const words = [item.key, evaluatorName(item), description, ...(metadata?.metrics ?? []),
      ...filters.objective.map(objective => filterLabel(t, 'objective', objective))];
    return groups.every(group => selected[group].length === 0 || (group === 'tags'
      ? selected[group].every(value => filters[group].includes(value))
      : selected[group].some(value => filters[group].includes(value)))) &&
      words.some(value => value?.toLocaleLowerCase().includes(search));
  });
  const current = Math.min(page, Math.max(1, Math.ceil(visible.length / EVALUATORS_PER_PAGE)));
  const activeModel = model?.projectId === projectId ? model.active : undefined;
  const inspectedMetadata = inspected && metadataFor(inspected);

  return <div className={styles.catalog}>
    <aside className={styles.filters} aria-label={t('evaluation.evaluatorLibrary.filters')}>
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h3 className="ai-section-title">{t('evaluation.evaluatorLibrary.filters')}</h3>
        <button type="button" className="ai-btn-s" onClick={() => { setSelected(emptyFilters); setQuery(''); goToPage(1); }}>
          {t('evaluation.evaluatorLibrary.clear')}
        </button>
      </div>
      {groups.map(group => {
        const available = new Set(facets.flatMap(item => item.filters[group]));
        const options = orderedOptions[group]?.filter(value => available.has(value)) ?? [...available];
        return <FilterGroup key={group} title={t('evaluation.presetParity.' + group)} values={options}
        label={value => filterLabel(t, group, value)} selected={selected[group]} toggle={value => {
          setSelected(previous => ({ ...previous, [group]: previous[group].includes(value)
            ? previous[group].filter(item => item !== value) : [...previous[group], value] }));
          goToPage(1);
        }} />;
      })}
    </aside>
    <section className={styles.results}>
      <div ref={list} className={styles.scrollPane}>
        <Input type="search" value={query} className="mb-3.5 h-[34px] w-full rounded-lg bg-card px-3 text-[12.5px] md:text-[12.5px]"
          aria-label={t('evaluation.evaluatorLibrary.searchPresets')} placeholder={t('evaluation.evaluatorLibrary.searchPresets')}
          onChange={event => { setQuery(event.target.value); goToPage(1); }} />
        {visible.length ? <ul className={styles.cards}>
          {visible.slice((current - 1) * EVALUATORS_PER_PAGE, current * EVALUATORS_PER_PAGE).map(({ item }) => <PresetCard
            key={item.key + '@' + item.version} entry={item} name={evaluatorName(item)}
            description={evaluatorDescription(item)} model={activeModel} open={() => setInspected(item)} t={t} />)}
        </ul> : <EmptyState title={t(result.items.length ? 'evaluation.evaluatorLibrary.noMatches' : 'evaluation.evaluatorCatalog.noEvaluatorsAreRegistered')} />}
      </div>
      <EvaluatorPagination total={visible.length} page={current} setPage={goToPage} className={styles.pagination} />
    </section>
    {inspected && <PresetEvaluatorModal item={inspected} name={evaluatorName(inspected)}
      versions={result.items.filter(item => item.key === inspected.key)}
      tags={evaluatorFilters(inspected).tags.filter(tag => inspectedMetadata || tag === 'benchmark' || tag === 'reference')
        .map(tag => filterLabel(t, 'tags', tag))}
      description={evaluatorDescription(inspected)} onVersionChange={setInspected} onClose={() => setInspected(undefined)} />}
  </div>;
}

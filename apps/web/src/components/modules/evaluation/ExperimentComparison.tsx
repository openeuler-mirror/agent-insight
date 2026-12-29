'use client';

import { ChoiceSelect } from '@/components/shared/ui/choice-select';
import { ArrowLeft, ChevronDown, Share as ExportIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useMemo, useRef, useState } from 'react';
import { PageContainer } from '@/components/shared/layout/PageContainer';
import { WorkspaceTopBar } from '@/components/shared/layout/WorkspaceShell';
import { Button } from '@/components/shared/ui/button';
import { Pagination } from '@/components/modules/diagnosis/pagination';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import {
  experimentSkillLabel, compareRow, comparisonCsv, comparisonIssue, comparisonLetter, comparisonStats, comparisonView,
  comparisonWarning, roundRecovery, scoreLabel,
  type ComparisonCase, type ComparisonMetric, type ComparisonRow, type ComparisonRun,
} from '@/lib/modules/evaluation/experiment-comparison';
import { evaluatorLabels } from './EvaluatorCatalog';
import type { useExperimentComparison } from './useExperimentComparison';
import styles from './ExperimentComparison.module.css';

const k = 'evaluation.compare.';
const filters = ['all', 'regressed', 'improved', 'earlierLosses'] as const;
type Filter = typeof filters[number];
type Selection = ReturnType<typeof useExperimentComparison>;
type Inspect = { row: ComparisonRow; metric: ComparisonMetric; index?: number };
const num = (value?: number) => value === undefined ? '-' : String(Number(value.toFixed(2)));
const tone = (delta: number) => delta > 0 ? 'text-[var(--tag-green-fg)]' : delta < 0 ? 'text-[var(--tag-red-fg)]' : 'text-foreground-muted';

function config({ experiment, cases, metrics }: ComparisonRun, t: Translate) {
  const { plan, listSummary, skill } = experiment;
  const execution = plan.mode === 'benchmark' ? plan : plan.mode === 'device_execute_then_score' ? plan.deviceSelection : undefined;
  const source = plan.mode === 'score_only' ? plan.sourceAgent ?? plan.watch ?? plan.comparison : undefined;
  return {
    Agent: source && 'allAgents' in source ? t('evaluation.flow.allAgents') : execution?.agent ?? source?.agentName ?? listSummary?.agentName,
    Version: plan.mode === 'device_execute_then_score' ? plan.agentVersion?.revision : undefined,
    Host: execution?.clientId ?? (plan.mode === 'execute_then_score' ? plan.executionTarget : undefined),
    Model: execution?.model ?? skill?.model,
    Skill: experimentSkillLabel(experiment, t('evaluation.flow.disabledSkill')),
    Dataset: plan.dataset?.revision,
    Cases: cases.length,
    Metrics: metrics.map(m => m.name + ' · ' + m.version).sort().join(', '),
    Concurrency: plan.mode !== 'score_only' ? plan.concurrency : undefined,
    Timeout: plan.mode === 'benchmark' ? plan.timeoutSeconds : plan.mode !== 'score_only' ? plan.agentTimeoutSeconds : undefined,
  };
}

function scoreHint(t: Translate, item: ComparisonCase | undefined, metric: ComparisonMetric) {
  const result = item?.results.get(metric.id);
  if (result?.status !== 'scored') return result?.reason || t(k + 'legend');
  const description = t(k + 'raw', { score: result.score, min: result.minimum, max: result.maximum });
  return result.humanScore == null ? description : t(k + 'human') + ' ' + result.humanScore + ' · ' + description;
}

function Letter({ index }: { index: number }) {
  return <span className={styles.letter}>{comparisonLetter(index)}</span>;
}

const Inspector = dynamic(() => import('./ExperimentCaseComparison'));

function download(text: string) {
  const uri = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = uri;
  link.download = 'experiment-comparison.csv';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(uri), 1000);
}

export function ExperimentComparison({ projectId, selection, retry }: { projectId: string; selection: Selection; retry(): void }) {
  const { t } = useI18n();
  const { table, error, ready, loaded, ids, adjust } = selection;
  const [metricId, setMetric] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [inspect, setInspect] = useState<Inspect>();
  const [showConfig, setShowConfig] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const sheet = useRef<HTMLDivElement>(null);
  const { runs, shared, rows } = table;
  const { metric, columns: metrics, detailOnly } = useMemo(() => comparisonView(table, metricId), [table, metricId]);
  const labels = useMemo(() => evaluatorLabels(t), [t]);
  const label = (m: ComparisonMetric) => (m.key === 'preset-skill-trigger' ? t('evaluation.flow.triggerMetric') : labels[m.key]?.name ?? m.name) +
    (metrics.some(other => other.key === m.key && other.version !== m.version) ? ' · ' + m.version : '');
  const active = useMemo(() => metric && comparisonStats(table, metric), [metric, table]);
  const diffs = useMemo(() => metric && rows.map(row => ({ row, ...compareRow(row, metric) })), [rows, metric]);
  const recovery = useMemo(() => metric && roundRecovery(table, metric), [table, metric]);
  const title = <span className="flex items-center gap-2">
    <Button size="sm" variant="ghost" onClick={adjust}><ArrowLeft size={14} />{t('common.back')}</Button>
    {t(k + 'title')}</span>;
  if (!ready || !metric || !active || !diffs) return <>
    <WorkspaceTopBar title={title} />
    <PageContainer><div className="flex flex-wrap items-center gap-3 text-sm">
      <span role={error || loaded ? 'alert' : 'status'}>{error || (!loaded ? t(k + 'checking') : t(k + (table.reason ?? 'pick')))}</span>
      {error && <Button size="sm" variant="outline" onClick={retry}>{t('evaluation.experimentWorkspace.refresh')}</Button>}
    </div></PageContainer>
  </>;
  const needle = query.trim().toLowerCase();
  const matches = diffs.filter(({ row }) => !needle || [row.key, ...row.items.flatMap(c => c
    ? [c.id, c.input, ...c.turns, c.reference, c.output, c.context] : [])].join('\n').toLowerCase().includes(needle));
  const earlierLosses = recovery ? new Set(recovery.lost) : undefined;
  const activeFilter = filter === 'earlierLosses' && !earlierLosses ? 'all' : filter;
  function filterRows(f: Filter) {
    if (f === 'all') return matches;
    if (f === 'earlierLosses') return matches.filter(({ row }) => earlierLosses?.has(row.key));
    return matches.filter(diff => diff.status === f);
  }
  const rank = { regressed: 0, improved: 1, unchanged: 2, excluded: 3 };
  const filtered = filterRows(activeFilter).sort((a, b) => rank[a.status] - rank[b.status]);
  const showFilters = activeFilter !== 'all' || matches.some(diff => diff.status === 'regressed' || diff.status === 'improved');
  const current = Math.min(page, Math.max(1, Math.ceil(filtered.length / size)));
  const position = inspect ? filtered.findIndex(({ row }) => row.key === inspect.row.key) : -1;
  const configs = runs.map(run => config(run, t));
  const fields = (Object.keys(configs[0]) as (keyof ReturnType<typeof config>)[])
    .filter(field => new Set(configs.map(item => item[field])).size > 1);
  const showRows = filtered.slice((current - 1) * size, current * size);
  const scopeName = table.byTrace ? t(k + 'byTrace') : runs[0].datasetName ?? runs[0].datasetId;
  return <>
    <WorkspaceTopBar title={title} actions={
      <Button size="sm" variant="outline" disabled={!filtered.length}
        onClick={() => download(comparisonCsv(table, filtered.map(item => item.row), metric))}><ExportIcon size={14} />{t(k + 'export')}</Button>
    } />
    <PageContainer className={styles.page}>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold">{scopeName}</h2>
        <span className="text-foreground-muted">{t(k + 'runCount', { count: runs.length })}</span>
        {fields.length > 0 && <button className="ml-auto inline-flex items-center gap-1 hover:text-primary"
          aria-expanded={showConfig} onClick={() => setShowConfig(!showConfig)}>
          {t(k + 'differences')} <ChevronDown className={showConfig ? 'rotate-180' : ''} size={14} /></button>}
      </div>
      <div className={styles.frame}>
        <table style={{ minWidth: 232 + runs.length * 258 }}>
          <colgroup><col style={{ width: 232 }} />{ids.map(id => <col key={id} />)}</colgroup>
          <tbody>
            <tr><th scope="row" className={styles.pin + ' ' + styles.info}>
              <p className="mb-2 font-medium">{t(k + 'averageScale')}</p>
              {shared.length === 1 ? <strong className="text-sm">{label(metric)}</strong> :
                <ChoiceSelect label={t(k + 'metric')} className="h-8 w-full text-xs" value={metric.id}
                  onValueChange={nextValue => {
                    setMetric(nextValue);
                    setFilter('all');
                    setPage(1);
                    sheet.current?.scrollTo(0, 0);
                  }}>
                  {shared.map(m => <option key={m.id} value={m.id}>{label(m)}</option>)}
                </ChoiceSelect>}
              <p className={'mt-2 ' + styles.muted}>{t(k + 'included', { count: active.count, total: rows.length })}</p>
            </th>
            {runs.map(({ experiment }, i) => {
              const stat = active.values[i];
              const delta = stat.average! - active.values[0].average!;
              const description = [configs[i].Skill, configs[i].Agent, configs[i].Version, configs[i].Model].filter(Boolean).join(' · ');
              return <td key={experiment.id} className={styles.info + (i ? '' : ' ' + styles.base)}>
                <div className="flex items-center gap-2"><Letter index={i} />
                  <Link className="truncate font-semibold hover:text-primary" title={experiment.name}
                    href={'/experiments/' + encodeURIComponent(experiment.id)}>{experiment.name}</Link>
                  {!i && <span className="shrink-0 text-primary">{t(k + 'base')}</span>}</div>
                {description && <p className={'mt-1 truncate ' + styles.muted} title={description}>{description}</p>}
                <p className="mt-2 flex items-baseline gap-2">
                  <strong className="text-2xl">{num(stat.average)}</strong>
                  {i > 0 && <span className={tone(delta)}>{delta ? (delta > 0 ? '↑ ' : '↓ ') + num(Math.abs(delta)) : t(k + 'unchanged')}</span>}
                </p>
                {i > 0 && <div className="mt-1 flex gap-3">
                  {stat.regressed > 0 && <span className={tone(-1)}>{t(k + 'regressed')} {stat.regressed}</span>}
                  {stat.improved > 0 && <span className={tone(1)}>{t(k + 'improved')} {stat.improved}</span>}
                </div>}
              </td>;
            })}</tr>
            {showConfig && fields.map(field => <tr key={field}><th className={styles.pin} scope="row">{t(k + 'config' + field)}</th>
              {configs.map((values, i) => <td key={ids[i]} className={i ? '' : styles.base}>{values[field] ?? '-'}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
      {detailOnly.length > 0 && <p className="text-foreground-muted">
        {detailOnly.map(({ metric: other, scored }) => <span key={other.id} className="mr-2">
          {scored < runs.length ? t(k + 'partial', { name: label(other), count: scored, total: runs.length })
            : t(k + 'noSharedCases', { name: label(other) })}
        </span>)}
      </p>}
      {recovery && <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-background-secondary px-4 py-3">
        <span>{t(k + (recovery.prior === undefined ? 'recoveryHistory' : 'recovery'), {
          ...(recovery.prior !== undefined && {
            prior: runs[recovery.prior].experiment.optimization!.round, left: comparisonLetter(recovery.prior),
          }),
          latest: runs[recovery.latest].experiment.optimization!.round, right: comparisonLetter(recovery.latest),
          lost: recovery.lost.length, restored: recovery.restored.length, remaining: recovery.lost.length - recovery.restored.length,
        })}</span>
      </div>}
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <h2 className="mr-3 text-sm font-semibold">{t(k + 'matrix')}</h2>
        {showFilters && filters.map(f => {
          if (f === 'earlierLosses' && !earlierLosses) return null;
          const count = filterRows(f).length;
          if (f !== 'all' && !count && activeFilter !== f) return null;
          return <button key={f} aria-pressed={activeFilter === f} className={'rounded-md px-3 py-2 ' +
            (activeFilter === f ? 'bg-primary-subtle font-medium text-primary' : 'hover:bg-background-secondary')}
            onClick={() => { setFilter(f); setPage(1); }}>{t(k + f)} {count}</button>;
        })}
        {rows.length > 10 && <input type="search" className={'ml-auto w-52 ' + styles.control} placeholder={t(k + 'caseSearch')} value={query}
          onChange={e => { setQuery(e.target.value); setPage(1); }} />}
      </div>
      <div ref={sheet} className={styles.frame + ' ' + styles.sheet}>
        <table aria-label={t(k + 'matrix')} style={{ minWidth: 232 + runs.length * metrics.length * 110 }}>
          <colgroup><col style={{ width: 232 }} /></colgroup>
          {metrics.map(m => <colgroup span={runs.length} key={m.id} />)}
          <thead><tr><th rowSpan={2} className={styles.pin} scope="col">{t(k + 'case')}
            {metrics.length > 1 && <p className="mt-1 font-normal normal-case text-foreground-muted">{t(k + 'changeMetric', { name: label(metric) })}</p>}
          </th>
            {metrics.map(m => <th key={m.id} colSpan={runs.length} title={m.key + ' · ' + m.version} scope="colgroup"
              className={metrics.length > 1 && m.id === metric.id ? styles.current : undefined}>
              <span className="inline-block truncate">{label(m)}</span>
            </th>)}</tr>
            <tr>{metrics.flatMap(m => runs.map(({ experiment }, i) => <th key={m.id + experiment.id} scope="col"
              title={experiment.name} className={i ? '' : styles.base}><Letter index={i} />
              {i === 0 && <span className="ml-1 text-[10px] text-primary">{t(k + 'base')}</span>}
              <p className="mt-1 truncate text-[11px] text-foreground-secondary">{experiment.name}</p></th>))}</tr>
          </thead>
          <tbody>{showRows.map(({ row, status, reason, differences }) => {
            const example = row.items.find(Boolean)!;
            const warning = comparisonWarning(reason);
            const names = differences.flatMap((d, i) => d && (d < 0 ? status === 'regressed' : status === 'improved') ? [comparisonLetter(i)] : []);
            return <tr key={row.key}><th scope="row" className={styles.pin}>
              <div className="flex items-center gap-1"><button title={row.key} className="truncate font-medium text-primary hover:underline"
                onClick={() => setInspect({ row, metric })}>{row.key}</button>
                {example.turns.length > 1 && <span className="ai-badge-gr shrink-0">{t(k + 'turns', { count: example.turns.length })}</span>}
                {warning ? <span className="ai-badge-y ml-auto shrink-0">{t(k + warning)}</span>
                  : names.length > 0 && <span className={(status === 'regressed' ? 'ai-badge-r' : 'ai-badge-g') + ' ml-auto shrink-0'} title={names.join(', ')}>
                    {names.slice(0, 2).join(',')}{names.length > 2 && '…'} {t(k + status)}</span>}</div>
              {recovery?.lost.includes(row.key) && <p className={'mt-1 text-[11px] ' +
                (recovery.restored.includes(row.key) ? 'text-success' : 'text-error')}>
                {t(k + (recovery.restored.includes(row.key) ? 'restored' : 'notRestored'),
                  { round: runs[recovery.latest].experiment.optimization!.round })}</p>}
              <p className="mt-1 line-clamp-2">{example.turns.join('\n')}</p>
              {example.reference && <p className={styles.muted + ' truncate'}>{t(k + 'referenceLabel')}　{example.reference}</p>}
            </th>
            {metrics.flatMap(m => {
              const excluded = comparisonIssue(row, m);
              return row.items.map((item, i) => {
                const value = scoreLabel(item, m);
                const delta = excluded ? 0 : item!.scores.get(m.id)! - row.items[0]!.scores.get(m.id)!;
                const detail = t(k + 'jump', { name: [row.key, label(m), runs[i].experiment.name].join(' · ') });
                const hint = scoreHint(t, item, m);
                return <td key={m.id + ids[i]} className={i ? '' : styles.base}
                  data-delta={excluded ? 'excluded' : delta < 0 ? 'down' : delta > 0 ? 'up' : 'equal'}>
                  {value === '-' ? <span title={item ? hint : t(k + 'missing')}>-</span> :
                    <button title={hint} aria-label={detail + ' · ' + value} onClick={() => setInspect({ row, metric: m, index: i })}>
                      {value}{delta ? delta < 0 ? ' ↓' : ' ↑' : ''}
                      {item?.results.get(m.id)?.humanScore != null && <p className={styles.muted}>{t(k + 'human')}</p>}
                    </button>}
                </td>;
              });
            })}</tr>;
          })}</tbody>
        </table>
        {!showRows.length && <p className="p-6 text-center text-foreground-muted">{t(k + 'empty')}</p>}
      </div>
      {filtered.length > 10 && <Pagination summary={(start, end, total) => t(k + 'range', { start, end, total })}
        pageSizeLabel={count => t(k + 'pageSize', { count })}
        page={current} total={filtered.length} pageSize={size} pageSizes={[10, 20, 50, 100]} onPageChange={setPage}
        onPageSizeChange={value => { setSize(value); setPage(1); }} />}
      {inspect && position >= 0 && <Inspector projectId={projectId} row={filtered[position].row} metric={inspect.metric}
        initialIndex={inspect.index} table={table} position={position} count={filtered.length} label={label}
        hint={item => scoreHint(t, item, inspect.metric)} onClose={() => setInspect(undefined)}
        onMove={next => {
          setInspect({ ...inspect, row: filtered[next].row });
          setPage(1 + Math.floor(next / size));
        }} />}
    </PageContainer>
  </>;
}

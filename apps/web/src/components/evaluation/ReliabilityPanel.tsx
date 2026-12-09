'use client';

import { Fragment, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import type { Translate } from '@/i18n/messages';
import type {
  ReliabilityConditionSummary,
  ReliabilityDimensionSummary,
  ReliabilityEvidence,
  ReliabilityExclusionReason,
  ReliabilityMetricSummary,
  ReliabilityMetricValue,
  ReliabilitySummary,
} from '@/lib/api/benchmark';
import {
  RELIABILITY_CLASS_KEYS,
  RELIABILITY_CONSISTENCY_FORMULA,
  RELIABILITY_EXCLUSION_ORDER,
  RELIABILITY_ROBUSTNESS_FORMULA,
  reliabilityClassDescription,
  reliabilityClassLabel,
  reliabilityConditionLabel,
  reliabilityExclusionLabel,
  translateServerReliabilityReason,
} from '@/lib/harbor-reliability';

const pct = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);
const muted: React.CSSProperties = { color: 'var(--foreground-muted)' };
const secondary: React.CSSProperties = { color: 'var(--foreground-secondary)' };

const SERIES = [['#2a78d6', '#3987e5'], ['#eb6834', '#d95926'], ['#1baf7a', '#199e70']];
const seriesColor = (index: number) => `var(--rel-series-${index % SERIES.length})`;
const SERIES_CSS = `.reliability-panel{${SERIES.map(([light], i) => `--rel-series-${i}:${light}`).join(';')}}
[data-theme='dark'] .reliability-panel{${SERIES.map(([, dark], i) => `--rel-series-${i}:${dark}`).join(';')}}`;

const KNOWN_DIMENSION_KEYS = new Set(['consistency', 'robustness', 'diagnostic']);
const KNOWN_METRIC_TERMS: Readonly<Record<string, readonly string[]>> = {
  OUTC: ['p'],
  TRAJ_D: ['JSD'],
  TRAJ_S: ['D', 'N'],
  RES: ['CV', 'exp'],
};

function dimensionText(dimension: ReliabilityDimensionSummary, field: 'label' | 'explain' | 'help', t: Translate): string {
  if (KNOWN_DIMENSION_KEYS.has(dimension.key)) {
    return t(`evaluation.reliability.dimensions.${dimension.key}.${field}`);
  }
  return dimension[field];
}

function metricText(metric: ReliabilityMetricSummary, field: 'title' | 'explain' | 'help', t: Translate): string {
  if (Object.hasOwn(KNOWN_METRIC_TERMS, metric.name)) {
    return t(`evaluation.reliability.metrics.${metric.name}.${field}`);
  }
  return metric[field];
}

function metricCalculation(metric: ReliabilityMetricSummary | undefined, robustness: boolean, t: Translate) {
  if (robustness) {
    return {
      terms: [
        ['A', t('evaluation.reliability.robustnessCalc.termA')],
        ['B', t('evaluation.reliability.robustnessCalc.termB')],
        ['r', t('evaluation.reliability.robustnessCalc.termR')],
        ['n', t('evaluation.reliability.robustnessCalc.termN')],
      ] as const,
      formula: t('evaluation.reliability.robustnessCalc.formula', { formula: RELIABILITY_ROBUSTNESS_FORMULA }),
      detail: t('evaluation.reliability.robustnessCalc.detail'),
    };
  }
  if (!metric) return undefined;
  const termSymbols = KNOWN_METRIC_TERMS[metric.name];
  if (!termSymbols) return metric.calculation;
  return {
    terms: termSymbols.map(symbol => [symbol, t(`evaluation.reliability.metrics.${metric.name}.term_${symbol}`)] as const),
    formula: t(`evaluation.reliability.metrics.${metric.name}.formula`),
    detail: t(`evaluation.reliability.metrics.${metric.name}.detail`),
  };
}

function dataNote(metric: ReliabilityMetricValue, unitKey: 'perturbations' | 'tasks' | 'metrics', locale: 'zh' | 'en', t: Translate): string | null {
  if (metric.value === null) {
    const reason = translateServerReliabilityReason(metric.reason, locale, t);
    return reason ? t('evaluation.reliability.noDataWithReason', { reason }) : t('evaluation.reliability.noData');
  }
  if (metric.observed < metric.required) {
    return t('evaluation.reliability.partialCoverage', {
      observed: metric.observed,
      required: metric.required,
      unit: t(`evaluation.reliability.units.${unitKey}`),
    });
  }
  return null;
}

function CompositionBar({ dimensions }: { dimensions: ReliabilityDimensionSummary[] }) {
  return (
    <div aria-hidden="true" style={{ display: 'flex', gap: 2, height: 10 }}>
      {dimensions.map((dimension, index) => {
        const value = dimension.score?.value ?? null;
        return (
          <div key={dimension.key} style={{
            flex: 1,
            borderRadius: 4,
            overflow: 'hidden',
            background: value === null ? 'var(--border)' : `color-mix(in srgb, ${seriesColor(index)} 18%, transparent)`,
          }}>
            <div style={{
              width: `${Math.max(0, Math.min(1, value ?? 0)) * 100}%`,
              height: '100%',
              background: seriesColor(index),
            }} />
          </div>
        );
      })}
    </div>
  );
}

function NavRow({ id, selected, onSelect, swatch, label, value, note }: {
  id: string;
  selected: boolean;
  onSelect: (view: string) => void;
  swatch?: string;
  label: string;
  value: number | null;
  note?: string | null;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      role="tab"
      id={`reliability-tab-${id}`}
      aria-selected={selected}
      aria-controls={`reliability-view-${id}`}
      aria-label={`${label} ${pct(value)}`}
      onClick={() => onSelect(id)}
      style={{
        display: 'grid',
        gridTemplateColumns: 'auto minmax(0, 1fr) auto',
        gap: '2px 8px',
        alignItems: 'center',
        width: '100%',
        textAlign: 'left',
        padding: '8px 10px',
        borderRadius: 8,
        cursor: 'pointer',
        font: 'inherit',
        color: 'inherit',
        border: `1px solid ${selected ? 'var(--primary)' : 'transparent'}`,
        background: selected ? 'color-mix(in srgb, var(--primary) 8%, transparent)' : 'none',
      }}
    >
      <span style={{
        width: 10,
        height: 10,
        borderRadius: 3,
        background: swatch ?? 'transparent',
        border: swatch ? 0 : '1px solid var(--foreground-muted)',
      }} />
      <span style={{ fontSize: 13, fontWeight: 600 }}>{label}</span>
      <span style={{ fontSize: 13, fontWeight: 600 }}>{value === null ? <span style={muted}>{t('evaluation.reliability.noDataShort')}</span> : pct(value)}</span>
      {note && <span style={{ gridColumn: '2 / -1', fontSize: 11.5, color: 'var(--warning, var(--foreground-secondary))' }}>{note}</span>}
    </button>
  );
}

const cell: React.CSSProperties = { padding: '8px 10px', borderTop: '1px solid var(--border)', textAlign: 'left', verticalAlign: 'top' };
const head: React.CSSProperties = { padding: '7px 10px', fontWeight: 600, textAlign: 'left', whiteSpace: 'nowrap', ...muted };
const nameHead: React.CSSProperties = { ...head, width: '29%' };
const scoreHead: React.CSSProperties = { ...head, width: '19%' };
const table: React.CSSProperties = { width: '100%', minWidth: 320, tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 12.5 };

function CalculationTooltip({ title, renderTrigger, children }: {
  title: string;
  renderTrigger: (props: {
    ref: React.RefObject<HTMLButtonElement | null>;
    open: boolean;
    tooltipId: string;
    onMouseEnter: () => void;
    onMouseLeave: () => void;
    onFocus: () => void;
    onBlur: () => void;
    onClick: () => void;
    onKeyDown: (event: React.KeyboardEvent) => void;
  }) => ReactElement;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tooltipId = useId();

  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  const show = () => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
    setRect(triggerRef.current?.getBoundingClientRect() ?? null);
    setOpen(true);
  };

  const hideSoon = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setOpen(false), 120);
  };

  const content = (
    <div
      role="tooltip"
      id={tooltipId}
      onMouseEnter={show}
      onMouseLeave={hideSoon}
      className="z-[9999] max-w-[min(22rem,calc(100vw-2rem))] space-y-2 whitespace-normal rounded-md border border-border bg-card p-3 text-left text-xs leading-relaxed text-foreground shadow-md"
      style={rect && typeof window !== 'undefined' ? {
        position: 'fixed',
        top: Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 240)),
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 360)),
      } : { position: 'absolute', top: '100%', left: 0, marginTop: 6 }}
    >
      <p className="font-semibold">{title}</p>
      {children}
    </div>
  );

  return (
    <span className="relative inline-flex items-center">
      {renderTrigger({
        ref: triggerRef,
        open,
        tooltipId,
        onMouseEnter: show,
        onMouseLeave: hideSoon,
        onFocus: show,
        onBlur: hideSoon,
        onClick: () => (open ? setOpen(false) : show()),
        onKeyDown: event => { if (event.key === 'Escape') setOpen(false); },
      })}
      {open && (typeof document !== 'undefined' && rect ? createPortal(content, document.body) : content)}
    </span>
  );
}

function FormulaHelp({ label, formula, children }: { label: string; formula: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1">{children}</dl>
      <p className="rounded bg-background-secondary px-2 py-1" aria-label={t('evaluation.reliability.formulaAria', { label })}>
        <code className="break-words whitespace-pre-line">{formula}</code>
      </p>
    </>
  );
}

function MetricHelp({ calculation, help, label, note }: {
  calculation?: { terms: ReadonlyArray<readonly [string, string]>; formula: string; detail: string };
  help?: string;
  label: string;
  note: string | null;
}) {
  const { t } = useI18n();
  return (
    <CalculationTooltip
      title={t('evaluation.reliability.howCalculated', { label })}
      renderTrigger={({ ref, open, tooltipId, ...handlers }) => (
        <button
          ref={ref}
          type="button"
          aria-label={t('evaluation.reliability.howCalculated', { label })}
          aria-describedby={open ? tooltipId : undefined}
          className="cursor-help rounded-sm text-left underline decoration-dotted underline-offset-4 focus-visible:ring-2 focus-visible:ring-primary"
          {...handlers}
        >
          {label}
        </button>
      )}
    >
      {calculation ? (
        <>
          <FormulaHelp label={label} formula={calculation.formula}>
            {calculation.terms.map(([symbol, meaning]) => (
              <Fragment key={symbol}>
                <dt><code>{symbol}</code></dt>
                <dd>{meaning}</dd>
              </Fragment>
            ))}
          </FormulaHelp>
          <p>{calculation.detail}</p>
        </>
      ) : (
        help && <p>{help}</p>
      )}
      {note && <p className="text-foreground-muted">{note}</p>}
    </CalculationTooltip>
  );
}

function DetailHead({ label, value, children, helpTitle }: {
  label: string;
  value: number | null;
  children: ReactNode;
  helpTitle?: string;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-2">
      <span style={{ fontSize: 15, fontWeight: 700 }}>{label}</span>
      <span className="tabular-nums" style={{ fontSize: 20, fontWeight: 600 }}>{pct(value)}</span>
      <CalculationTooltip
        title={helpTitle ?? t('evaluation.reliability.howMeasured', { label })}
        renderTrigger={({ ref, open, tooltipId, ...handlers }) => (
          <button
            ref={ref}
            type="button"
            aria-label={t('evaluation.reliability.howCalculated', { label })}
            aria-describedby={open ? tooltipId : undefined}
            className="inline-flex size-6 cursor-help items-center justify-center self-center rounded-full text-foreground-muted hover:bg-background-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
            {...handlers}
          >
            <CircleHelp className="size-4" aria-hidden />
          </button>
        )}
      >
        {children}
      </CalculationTooltip>
    </div>
  );
}

function MetricTable({ dimension, summary }: { dimension: ReliabilityDimensionSummary; summary: ReliabilitySummary }) {
  const { t, locale } = useI18n();
  const robustness = dimension.key === 'robustness';
  const metricsByName = new Map(dimension.metrics.map(metric => [metric.name, metric]));
  const rowNames = robustness
    ? [...new Set([...RELIABILITY_CLASS_KEYS, ...summary.config.classes, ...metricsByName.keys()])]
    : [...metricsByName.keys()];
  const dimensionLabel = dimensionText(dimension, 'label', t);

  return (
    <table aria-label={robustness ? t('evaluation.reliability.robustnessTableAria') : t('evaluation.reliability.dimensionMetricsAria', { label: dimensionLabel })} style={table}>
      <thead>
        <tr>
          <th style={nameHead}>{t(robustness ? 'evaluation.reliability.perturbationTypeColumn' : 'evaluation.reliability.metricColumn')}</th>
          <th style={scoreHead}>{t('evaluation.reliability.scoreColumn')}</th>
          <th style={head}>{t('evaluation.reliability.meaningColumn')}</th>
        </tr>
      </thead>
      <tbody>
        {rowNames.map(name => {
          const metric = metricsByName.get(name);
          const selected = !robustness || summary.config.classes.includes(name);
          const value = selected ? metric?.value ?? null : null;
          const matchingConditions = robustness && selected ? summary.conditions.filter(row => row.class === name) : [];
          const abnormal = matchingConditions.filter(row => row.counted === 0 && row.slots > row.excluded.pending).length;
          const coverage = robustness && metric ? {
            ...metric,
            observed: matchingConditions.filter(row => row.ratio !== null).length,
            required: matchingConditions.length,
          } : metric;
          const note = !selected
            ? t('evaluation.reliability.classNotSelected')
            : coverage ? dataNote(coverage, robustness ? 'perturbations' : 'tasks', locale, t) : null;
          const label = robustness
            ? reliabilityClassLabel(name, t)
            : metric ? metricText(metric, 'title', t) : name;
          const description = robustness
            ? (reliabilityClassDescription(name, t) ?? (metric ? metricText(metric, 'explain', t) : ''))
            : (metric ? metricText(metric, 'explain', t) : '');
          const help = metric ? metricText(metric, 'help', t) : undefined;
          const calculation = metricCalculation(metric, robustness, t);
          return (
            <tr key={name}>
              <td style={cell}>
                <MetricHelp calculation={calculation} help={help} label={label} note={note} />
              </td>
              <td style={{ ...cell, fontWeight: 600 }}>
                {value === null
                  ? <span style={muted}>{t(selected ? 'evaluation.reliability.noDataShort' : 'evaluation.reliability.notSelected')}</span>
                  : pct(value)}
                {abnormal > 0 && (
                  <span style={{ display: 'block', fontSize: 11.5, fontWeight: 400, ...muted }}>
                    {abnormal === matchingConditions.length
                      ? t('evaluation.reliability.allConditionsAbnormal', { total: matchingConditions.length })
                      : t('evaluation.reliability.someConditionsAbnormal', { total: matchingConditions.length, abnormal })}
                  </span>
                )}
              </td>
              <td style={{ ...cell, ...secondary }}>
                {description}
                {selected && value === null && note && (
                  <span style={{ display: 'block', fontSize: 11.5, ...muted }}>{note}</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function AnsweredCount({ correct, total }: { correct: number; total: number }) {
  const { t } = useI18n();
  if (total === 0) return <span style={muted}>—</span>;
  if (total === 1) {
    return correct
      ? <span style={{ color: 'var(--success)' }}>{t('evaluation.reliability.answeredCorrectSingle')}</span>
      : <span style={{ color: 'var(--error)' }}>{t('evaluation.reliability.answeredIncorrectSingle')}</span>;
  }
  return <span>{t('evaluation.reliability.answeredCorrectMultiple', { correct, total })}</span>;
}

function ConditionRow({ row }: { row: ReliabilityConditionSummary }) {
  const { t, locale } = useI18n();
  const reasons = RELIABILITY_EXCLUSION_ORDER.filter(key => row.excluded[key] > 0);
  const separator = t('evaluation.shared.listSeparator');
  const impactText = row.ratio !== null
    ? (row.ratio >= 1
      ? t('evaluation.reliability.impact.none')
      : row.ratio <= 0
        ? t('evaluation.reliability.impact.failed')
        : t('evaluation.reliability.impact.partial', { ratio: pct(row.ratio) }))
    : row.counted === 0
      ? (reasons.length === 1 && reasons[0] === 'pending'
        ? reliabilityExclusionLabel('pending', t)
        : t('evaluation.reliability.abnormalRunReason', {
          reasons: reasons
            .filter(key => key !== 'pending')
            .map(key => reliabilityExclusionLabel(key, t))
            .join(separator) || t('evaluation.reliability.noResults'),
        }))
      : translateServerReliabilityReason(row.reason, locale, t);

  return (
    <tr title={`${row.name}${row.class ? ' · ' + reliabilityClassLabel(row.class, t) : ''}`}>
      <td style={cell}>
        {reliabilityConditionLabel(row.name, undefined, t)}
        {row.class && <span style={{ display: 'block', fontSize: 11, ...muted }}>{reliabilityClassLabel(row.class, t)}</span>}
      </td>
      <td style={cell}><AnsweredCount correct={row.countedCorrect} total={row.counted} /></td>
      <td style={{ ...cell, ...secondary }}>{impactText}</td>
    </tr>
  );
}

function ConditionTable({ summary }: { summary: ReliabilitySummary }) {
  const { t } = useI18n();
  const baselineRuns = summary.accuracy.baselineRuns ?? [];
  const baselineCorrect = baselineRuns.reduce((sum, run) => sum + run.correct, 0);
  const baselineTotal = baselineRuns.reduce((sum, run) => sum + run.total, 0);
  if (!summary.conditions.length) return null;

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-foreground-secondary">{t('evaluation.reliability.perSubtypeResults')}</h4>
        {baselineTotal > 0 && (
          <span className="text-xs text-foreground-muted">
            {t('evaluation.reliability.baselineSummary', { correct: baselineCorrect, total: baselineTotal })}
          </span>
        )}
      </div>
      <div className="overflow-x-auto">
        <table aria-label={t('evaluation.reliability.conditionTableAria')} style={table}>
          <thead>
            <tr>
              <th style={nameHead}>{t('evaluation.reliability.subtypeColumn')}</th>
              <th style={scoreHead}>{t('evaluation.reliability.perturbedResultColumn')}</th>
              <th style={head}>{t('evaluation.reliability.baselineComparisonColumn')}</th>
            </tr>
          </thead>
          <tbody>
            {summary.conditions.map(row => <ConditionRow key={row.name} row={row} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Harbor reliability evaluation summary panel with segmented dimension bar,
 * consistency metrics, and robustness class + per-subtype comparison tables.
 */
export function ReliabilityPanel({ summary, initialView = 'overall' }: { summary: ReliabilitySummary; initialView?: string }) {
  const { t, locale } = useI18n();
  const [view, setView] = useState(initialView);
  const scored = summary.dimensions.filter(dimension => dimension.inReliability && dimension.score);
  const missing = scored.filter(dimension => dimension.score?.value === null).map(dimension => dimensionText(dimension, 'label', t));
  const present = scored.filter(dimension => dimension.score?.value !== null).map(dimension => dimensionText(dimension, 'label', t));
  const separator = t('evaluation.shared.listSeparator');
  const overallNote = summary.reliability.value === null
    ? t('evaluation.reliability.noAvailableDimensions')
    : summary.reliability.partial
      ? t('evaluation.reliability.partialReliabilityNote', { present: present.join(separator), missing: missing.join(separator) })
      : null;

  const panel = (id: string, children: ReactNode) => view === id && (
    <div key={id} role="tabpanel" id={`reliability-view-${id}`} aria-labelledby={`reliability-tab-${id}`}
      style={{ display: 'grid', gap: 12, alignContent: 'start', minWidth: 0 }}>
      {children}
    </div>
  );

  return (
    <section aria-label={t('evaluation.reliability.sectionTitle')} className="reliability-panel"
      style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', borderRadius: 10, marginBottom: 14 }}>
      <style>{SERIES_CSS}</style>
      <h3 style={{ margin: 0, padding: '11px 16px', borderBottom: '1px solid var(--border)', fontSize: 12.5, fontWeight: 600 }}>
        {t('evaluation.reliability.sectionTitle')}
      </h3>
      <div style={{ padding: '12px 16px 16px', display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'stretch' }}>
        <div role="tablist" aria-label={t('evaluation.reliability.metricsTablistAria')} aria-orientation="vertical"
          style={{ flex: '0 1 280px', minWidth: 0, display: 'grid', gap: 4, alignContent: 'start' }}>
          <button
            type="button"
            role="tab"
            id="reliability-tab-overall"
            aria-selected={view === 'overall'}
            aria-controls="reliability-view-overall"
            aria-label={`${t('evaluation.reliability.overallReliability')} ${pct(summary.reliability.value)}`}
            onClick={() => setView('overall')}
            style={{
              display: 'grid',
              gap: 6,
              textAlign: 'left',
              padding: 10,
              borderRadius: 8,
              cursor: 'pointer',
              font: 'inherit',
              color: 'inherit',
              border: `1px solid ${view === 'overall' ? 'var(--primary)' : 'transparent'}`,
              background: view === 'overall' ? 'color-mix(in srgb, var(--primary) 8%, transparent)' : 'none',
            }}
          >
            <span style={{ fontSize: 12, ...muted }}>{t('evaluation.reliability.overallReliability')}</span>
            <span style={{ fontSize: 30, fontWeight: 650, lineHeight: 1.1 }}>{pct(summary.reliability.value)}</span>
            <CompositionBar dimensions={scored} />
            {overallNote && <span style={{ fontSize: 11.5, color: 'var(--warning, var(--foreground-secondary))' }}>{overallNote}</span>}
          </button>
          {scored.map((dimension, index) => (
            <NavRow
              key={dimension.key}
              id={dimension.key}
              selected={view === dimension.key}
              onSelect={setView}
              swatch={seriesColor(index)}
              label={dimensionText(dimension, 'label', t)}
              value={dimension.score?.value ?? null}
              note={dimension.score && dimension.score.value !== null ? dataNote(dimension.score, 'metrics', locale, t) : null}
            />
          ))}
        </div>
        <div style={{ flex: '1 1 360px', minWidth: 0, borderLeft: '1px solid var(--border)', paddingLeft: 20 }}>
          {panel('overall', (
            <>
              <DetailHead label={t('evaluation.reliability.overallReliability')} value={summary.reliability.value}>
                {scored.map(dimension => (
                  <p key={dimension.key}>
                    <strong>{dimensionText(dimension, 'label', t)}</strong>{' '}
                    {dimensionText(dimension, 'explain', t)}
                  </p>
                ))}
                <p>{t('evaluation.reliability.overallHelp')}</p>
              </DetailHead>
              <p className="m-0 text-sm leading-relaxed text-foreground-secondary">{t('evaluation.reliability.overviewExplain')}</p>
            </>
          ))}
          {summary.dimensions.filter(dimension => dimension.listed).map(dimension => panel(dimension.key, (
            <>
              <DetailHead
                label={dimensionText(dimension, 'label', t)}
                value={dimension.score?.value ?? null}
                helpTitle={dimension.key === 'robustness' ? t('evaluation.reliability.whatIsPerturbation') : undefined}
              >
                {dimension.key === 'robustness' ? (
                  <>
                    <p>{t('evaluation.reliability.robustnessTooltipIntro')}</p>
                    <p className="font-semibold">{t('evaluation.reliability.robustnessTooltipFormulaTitle')}</p>
                    <FormulaHelp label={dimensionText(dimension, 'label', t)} formula={RELIABILITY_ROBUSTNESS_FORMULA}>
                      <dt><code>A</code></dt>
                      <dd>{t('evaluation.reliability.robustnessCalc.termA')}</dd>
                      <dt><code>B</code></dt>
                      <dd>{t('evaluation.reliability.robustnessCalc.termB')}</dd>
                      <dt><code>r</code></dt>
                      <dd>{t('evaluation.reliability.robustnessCalc.termR')}</dd>
                    </FormulaHelp>
                    <p>{t('evaluation.reliability.robustnessTooltipSummary')}</p>
                  </>
                ) : (
                  <>
                    <p>{dimensionText(dimension, 'explain', t)}</p>
                    {dimension.key === 'consistency' && (
                      <FormulaHelp label={dimensionText(dimension, 'label', t)} formula={RELIABILITY_CONSISTENCY_FORMULA}>
                        <dt><code>{dimension.symbol}</code></dt>
                        <dd>{t('evaluation.reliability.consistencyScoreTerm')}</dd>
                        {dimension.metrics.filter(metric => metric.aggregate).map(metric => (
                          <Fragment key={metric.name}>
                            <dt><code>{metric.name}</code></dt>
                            <dd>{metricText(metric, 'title', t)}</dd>
                          </Fragment>
                        ))}
                        <dt><code>M</code></dt>
                        <dd>{t('evaluation.reliability.meanTerm')}</dd>
                      </FormulaHelp>
                    )}
                    <p>{dimensionText(dimension, 'help', t)}</p>
                  </>
                )}
              </DetailHead>
              <div className="overflow-x-auto">
                <MetricTable dimension={dimension} summary={summary} />
              </div>
              {dimension.key === 'robustness' && <ConditionTable summary={summary} />}
            </>
          )))}
        </div>
      </div>
    </section>
  );
}

/** Evidence status badge for a reliability run row and case detail card. */
export function ReliabilityEvidenceBadge({ condition, evidence }: {
  condition: string;
  evidence: Pick<ReliabilityEvidence, 'strict' | 'applied' | 'failedChecks'> | null;
}) {
  const { t } = useI18n();
  if (!evidence) return <span style={{ color: 'var(--foreground-muted)' }}>{t('evaluation.reliability.noEvidence')}</span>;
  if (evidence.strict && (condition === 'normal' || evidence.applied > 0)) {
    return <span style={{ color: 'var(--success)' }}>{t('evaluation.reliability.qualified')}</span>;
  }
  const reason = condition !== 'normal' && !evidence.applied
    ? reliabilityExclusionLabel('not_applied', t)
    : evidence.failedChecks[0]?.check || t('evaluation.reliability.incompleteEvidence');
  return (
    <span style={{ color: 'var(--warning, var(--error))' }} title={evidence.failedChecks.map(item => item.check).join('\n')}>
      {t('evaluation.reliability.unqualifiedWithReason', { reason })}
    </span>
  );
}

/** Case-detail card summarizing reliability perturbation evidence for one Harbor slot. */
export function ReliabilityEvidenceCard({ reliability }: {
  reliability: {
    condition: string;
    class: string | null;
    repeat: number;
    evidence: ReliabilityEvidence | null;
  };
}) {
  const { t } = useI18n();
  const evidence = reliability.evidence;
  const conditionName = reliabilityConditionLabel(reliability.condition, reliability.repeat, t);
  const className = reliability.class ? reliabilityClassLabel(reliability.class, t) : null;
  const statItem = (label: string, value: string) => (
    <div style={{ padding: '6px 10px', border: '1px solid var(--border)', borderRadius: 8 }}>
      <div style={{ fontSize: 10, color: 'var(--foreground-muted)' }}>{label}</div>
      <b style={{ fontSize: 12 }}>{value}</b>
    </div>
  );

  return (
    <div aria-label={t('evaluation.reliability.evidenceTitle')} style={{ display: 'grid', gap: 8 }}>
      <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
        <span>
          {t('evaluation.reliability.evidenceTitle')} · {conditionName}
          {className ? ` · ${className}` : ''}
          {' · '}
          {t('evaluation.reliability.repeatNumber', { repeat: reliability.repeat })}
        </span>
        <span className="font-normal">
          <ReliabilityEvidenceBadge condition={reliability.condition} evidence={evidence} />
        </span>
      </div>
      {evidence ? (
        <>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {statItem(t('evaluation.reliability.evidenceDecided'), String(evidence.decided))}
            {statItem(t('evaluation.reliability.evidenceApplied'), String(evidence.applied))}
            {statItem(t('evaluation.reliability.evidenceModelConfirmed'), String(evidence.modelFeedbackConfirmed))}
            {statItem(
              t('evaluation.reliability.evidenceAgentSeconds'),
              evidence.agentSeconds === null
                ? '—'
                : t('evaluation.reliability.secondsValue', { seconds: evidence.agentSeconds.toFixed(1) }),
            )}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--foreground-secondary)', overflowWrap: 'anywhere' }}>
            {t('evaluation.reliability.evidenceToolSequence')}{' '}
            {evidence.tools === null
              ? t('evaluation.reliability.noTrajectory')
              : evidence.tools.length
                ? evidence.tools.join(' → ')
                : t('evaluation.reliability.noToolCalls')}
          </div>
          {evidence.failedChecks.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, color: 'var(--warning, var(--error))' }}>
              {evidence.failedChecks.map((check, index) => (
                <li key={`${check.check}-${index}`}>{check.check}{check.detail ? `：${check.detail}` : ''}</li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <div style={{ fontSize: 11.5, color: 'var(--foreground-muted)' }}>
          {t('evaluation.reliability.missingEvidenceNote')}
        </div>
      )}
    </div>
  );
}

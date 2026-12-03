// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

// Harbor 可靠性评测结果区块：左边选、右边看。
// - 左边：总体可靠性大数字，下面一根分段条——每个维度一段，每段最多占 1/n，按该维度得分填充，
//   所以整根条填满的比例就是总体可靠性（维度分数的平均）。各维度是可点击的行。结果页不展示正确率。
// - 右边：总体可靠性说明评测用途，计算口径在问号里；各维度展示指标明细。
// 维度、指标、名称与说明都来自指标注册表（src/lib/benchmark/reliability/），这里不写死指标；代号和口径在悬浮提示里。
import { Fragment, useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { CONSISTENCY_FORMULA, RELIABILITY_EXPLAIN, RELIABILITY_HELP, ROBUSTNESS_CLASS_CALCULATION, ROBUSTNESS_FORMULA, type DimensionSummary,
  type ExclusionReason, type MetricSummary, type MetricValue, type ReliabilitySummary } from '@/lib/benchmark/reliability-metrics';
import { CLASS_COPY } from '@/components/eval/ReliabilityClassPicker';

/** 扰动运行没有计入鲁棒性的原因，结果页与证据标记共用同一套说法。 */
export const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  pending: '还没跑完', not_accepted: '评分无效', hook_failed: '扰动服务失联', not_applied: '扰动没有施加', feedback_unconfirmed: '模型没读到改动',
};

const pct = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);
const muted: React.CSSProperties = { color: 'var(--foreground-muted)' };
const secondary: React.CSSProperties = { color: 'var(--foreground-secondary)' };
const classLabel = (key: string) => CLASS_COPY[key]?.label ?? key;

/** 维度颜色：取自已校验的分类色板前几位（色盲可区分），按维度注册顺序固定分配，深色主题用对应深色档。 */
const SERIES = [['#2a78d6', '#3987e5'], ['#eb6834', '#d95926'], ['#1baf7a', '#199e70']];
const seriesColor = (index: number) => `var(--rel-series-${index % SERIES.length})`;
const SERIES_CSS = `.reliability-panel{${SERIES.map(([light], i) => `--rel-series-${i}:${light}`).join(';')}}
[data-theme="dark"] .reliability-panel{${SERIES.map(([, dark], i) => `--rel-series-${i}:${dark}`).join(';')}}`;

/** 数据缺失或不全时的提示文字，没有问题时返回 null。 */
function dataNote(metric: MetricValue, unit: string): string | null {
  if (metric.value === null) return metric.reason ? `暂无数据：${metric.reason}` : '暂无数据';
  if (metric.observed < metric.required) return `只有 ${metric.observed}/${metric.required} ${unit}有数据`;
  return null;
}

/** 分段条：每个维度一段、等宽，按得分填充；段与段之间留 2px 空隙。没有数据的段只画浅色底。 */
function CompositionBar({ dimensions }: { dimensions: DimensionSummary[] }) {
  return (
    <div aria-hidden="true" style={{ display: 'flex', gap: 2, height: 10 }}>
      {dimensions.map((dimension, index) => {
        const value = dimension.score!.value;
        return (
          <div key={dimension.key} style={{ flex: 1, borderRadius: 4, overflow: 'hidden',
            background: value === null ? 'var(--border)' : `color-mix(in srgb, ${seriesColor(index)} 18%, transparent)` }}>
            <div style={{ width: `${Math.max(0, Math.min(1, value ?? 0)) * 100}%`, height: '100%', background: seriesColor(index) }} />
          </div>
        );
      })}
    </div>
  );
}

type View = string;

/** 左边的维度选项展示名称和得分，数据不全时显示状态提示。 */
function NavRow({ id, selected, onSelect, swatch, label, value, note }: {
  id: View; selected: boolean; onSelect: (view: View) => void; swatch?: string;
  label: string; value: number | null; note?: string | null;
}) {
  return (
    <button type="button" role="tab" id={`reliability-tab-${id}`} aria-selected={selected} aria-controls={`reliability-view-${id}`}
      aria-label={`${label} ${pct(value)}`} onClick={() => onSelect(id)}
      style={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr) auto', gap: '2px 8px', alignItems: 'center', width: '100%',
        textAlign: 'left', padding: '8px 10px', borderRadius: 8, cursor: 'pointer', font: 'inherit', color: 'inherit',
        border: `1px solid ${selected ? 'var(--primary)' : 'transparent'}`,
        background: selected ? 'color-mix(in srgb, var(--primary) 8%, transparent)' : 'none' }}>
      <span style={{ width: 10, height: 10, borderRadius: 3, background: swatch ?? 'transparent',
        border: swatch ? 0 : '1px solid var(--foreground-muted)' }} />
      <span style={{ fontSize: 13, fontWeight: 600 }}>{label}</span>
      <span style={{ fontSize: 13, fontWeight: 600 }}>{value === null ? <span style={muted}>暂无</span> : pct(value)}</span>
      {note && <span style={{ gridColumn: '2 / -1', fontSize: 11.5, color: 'var(--warning, var(--foreground-secondary))' }}>{note}</span>}
    </button>
  );
}

const cell: React.CSSProperties = { padding: '8px 10px', borderTop: '1px solid var(--border)', textAlign: 'left', verticalAlign: 'top' };
const head: React.CSSProperties = { padding: '7px 10px', fontWeight: 600, textAlign: 'left', whiteSpace: 'nowrap', ...muted };
const nameHead: React.CSSProperties = { ...head, width: '29%' };
const scoreHead: React.CSSProperties = { ...head, width: '19%' };
const table: React.CSSProperties = { width: '100%', minWidth: 320, tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 12.5 };

/** 两个维度共用指标表。鲁棒性的得分按扰动大类汇总，可附运行异常数。 */
function MetricTable({ dimension, summary }: { dimension: DimensionSummary; summary: ReliabilitySummary }) {
  const robustness = dimension.key === 'robustness';
  const metricsByName = new Map(dimension.metrics.map(metric => [metric.name, metric]));
  const rowNames = robustness
    ? [...new Set([...Object.keys(CLASS_COPY), ...summary.config.classes, ...metricsByName.keys()])]
    : [...metricsByName.keys()];
  return (
    <table aria-label={robustness ? '各扰动类型结果' : `${dimension.label}各项指标`} style={table}>
      <thead>
        <tr>
          <th style={nameHead}>{robustness ? '扰动类型' : '指标'}</th>
          <th style={scoreHead}>得分</th>
          <th style={head}>含义</th>
        </tr>
      </thead>
      <tbody>
        {rowNames.map(name => {
          const metric = metricsByName.get(name);
          const selected = !robustness || summary.config.classes.includes(name);
          const value = selected ? metric?.value ?? null : null;
          const matchingConditions = robustness && selected ? summary.conditions.filter(row => row.class === name) : [];
          const abnormal = matchingConditions.filter(row => row.counted === 0 && row.slots > row.excluded.pending).length;
          const copy = robustness ? CLASS_COPY[name] : undefined;
          const coverage = robustness && metric ? {
            ...metric,
            observed: matchingConditions.filter(row => row.ratio !== null).length,
            required: matchingConditions.length,
          } : metric;
          const note = !selected ? '本次实验未选择此类扰动。'
            : coverage ? dataNote(coverage, robustness ? '种扰动' : '道题') : null;
          const label = robustness ? classLabel(name) : metric?.title ?? name;
          const calculation = metric?.calculation ?? (robustness ? ROBUSTNESS_CLASS_CALCULATION : undefined);
          return (
            <tr key={name}>
              <td style={cell}>
                <MetricHelp calculation={calculation} help={metric?.help} label={label} note={note} />
              </td>
              <td style={{ ...cell, fontWeight: 600 }}>
                {value === null ? <span style={muted}>{selected ? '暂无' : '未选择'}</span> : pct(value)}
                {abnormal > 0 && (
                  <span style={{ display: 'block', fontSize: 11.5, fontWeight: 400, ...muted }}>
                    {abnormal === matchingConditions.length ? `${matchingConditions.length} 种扰动的运行都出现异常`
                      : `${matchingConditions.length} 种扰动中 ${abnormal} 种运行出现异常`}
                  </span>
                )}
              </td>
              <td style={{ ...cell, ...secondary }}>
                {copy?.description ?? metric?.explain}
                {selected && value === null && note && <span style={{ display: 'block', fontSize: 11.5, ...muted }}>{note}</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** 符号释义放在公式前，便于逐项对照。 */
function FormulaHelp({ label, formula, children }: { label: string; formula: string; children: React.ReactNode }) {
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1">{children}</dl>
      <p className="rounded bg-muted px-2 py-1" aria-label={`${label}公式`}>
        <code className="break-words whitespace-pre-line">{formula}</code>
      </p>
    </>
  );
}

/** 表格项与标题问号共用浮层样式。 */
function CalculationTooltip({ title, trigger, children }: {
  title: string; trigger: React.ReactElement; children: React.ReactNode;
}) {
  return (
    <Tooltip delayDuration={200} disableHoverableContent>
      <TooltipTrigger asChild>{trigger}</TooltipTrigger>
      <TooltipContent side="bottom" align="start" sideOffset={6} hideArrow
        className="max-w-[min(22rem,calc(100vw-2rem))] space-y-2 whitespace-normal border border-border bg-card p-3 text-left text-xs leading-relaxed text-foreground text-wrap shadow-md">
        <p className="font-semibold">{title}</p>
        {children}
      </TooltipContent>
    </Tooltip>
  );
}

/** 悬停指标名时展示该项得分的计算步骤。 */
function MetricHelp({ calculation, help, label, note }: {
  calculation?: MetricSummary['calculation']; help?: string; label: string; note: string | null;
}) {
  return (
    <CalculationTooltip title={`${label}怎么算`} trigger={
      <button type="button" aria-label={`${label}怎么算`}
        className="cursor-help rounded-sm text-left underline decoration-dotted underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring">
        {label}
      </button>
    }>
      {calculation ? <>
        <FormulaHelp label={label} formula={calculation.formula}>
          {calculation.terms.map(([symbol, meaning]) => (
            <Fragment key={symbol}>
              <dt><code>{symbol}</code></dt>
              <dd>{meaning}</dd>
            </Fragment>
          ))}
        </FormulaHelp>
        <p>{calculation.detail}</p>
      </> : <p>{help}</p>}
      {note && <p className="text-foreground-muted">{note}</p>}
    </CalculationTooltip>
  );
}

/** 右侧标题统一使用分数后的问号展示指标说明。 */
function DetailHead({ label, value, children, helpTitle = `怎么衡量${label}` }: {
  label: string; value: number | null; children: React.ReactNode; helpTitle?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <span style={{ fontSize: 15, fontWeight: 700 }}>{label}</span>
      <span className="tabular-nums" style={{ fontSize: 20, fontWeight: 600 }}>{pct(value)}</span>
      <CalculationTooltip title={helpTitle} trigger={
        <button type="button" aria-label={`${label}怎么算`}
          className="inline-flex size-6 cursor-help items-center justify-center self-center rounded-full text-foreground-muted hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <CircleHelp className="size-4" aria-hidden />
        </button>
      }>
        {children}
      </CalculationTooltip>
    </div>
  );
}

/** @param initialView 初始选中的项：overall 或维度 key，默认 overall。 */
export function ReliabilityPanel({ summary, initialView = 'overall' }: { summary: ReliabilitySummary; initialView?: string }) {
  const [view, setView] = useState<View>(initialView);
  const scored = summary.dimensions.filter(dimension => dimension.inReliability && dimension.score);
  const missing = scored.filter(dimension => dimension.score!.value === null).map(dimension => dimension.label);
  const overallNote = summary.reliability.value === null ? '各维度都还没有可用的结果'
    : summary.reliability.partial ? `只算了${scored.filter(d => d.score!.value !== null).map(d => d.label).join('、')}，${missing.join('、')}暂无数据` : null;
  // 只渲染选中的详情，卡片高度随内容变化，不留空白。
  const panel = (id: View, children: React.ReactNode) => view === id && (
    <div key={id} role="tabpanel" id={`reliability-view-${id}`} aria-labelledby={`reliability-tab-${id}`}
      style={{ display: 'grid', gap: 12, alignContent: 'start', minWidth: 0 }}>
      {children}
    </div>
  );
  return (
    <section aria-label="可靠性" className="reliability-panel"
      style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', borderRadius: 10, marginBottom: 14 }}>
      <style>{SERIES_CSS}</style>
      <h3 style={{ margin: 0, padding: '11px 16px', borderBottom: '1px solid var(--border)', fontSize: 12.5, fontWeight: 600 }}>
        可靠性
      </h3>
      <div style={{ padding: '12px 16px 16px', display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'stretch' }}>
        <div role="tablist" aria-label="可靠性指标" aria-orientation="vertical"
          style={{ flex: '0 1 280px', minWidth: 0, display: 'grid', gap: 4, alignContent: 'start' }}>
          <button type="button" role="tab" id="reliability-tab-overall" aria-selected={view === 'overall'} aria-controls="reliability-view-overall"
            aria-label={`总体可靠性 ${pct(summary.reliability.value)}`} onClick={() => setView('overall')}
            style={{ display: 'grid', gap: 6, textAlign: 'left', padding: '10px', borderRadius: 8, cursor: 'pointer', font: 'inherit', color: 'inherit',
              border: `1px solid ${view === 'overall' ? 'var(--primary)' : 'transparent'}`,
              background: view === 'overall' ? 'color-mix(in srgb, var(--primary) 8%, transparent)' : 'none' }}>
            <span style={{ fontSize: 12, ...muted }}>总体可靠性</span>
            <span style={{ fontSize: 30, fontWeight: 650, lineHeight: 1.1 }}>{pct(summary.reliability.value)}</span>
            <CompositionBar dimensions={scored} />
            {overallNote && <span style={{ fontSize: 11.5, color: 'var(--warning, var(--foreground-secondary))' }}>{overallNote}</span>}
          </button>
          {scored.map((dimension, index) => (
            <NavRow key={dimension.key} id={dimension.key} selected={view === dimension.key} onSelect={setView} swatch={seriesColor(index)}
              label={dimension.label} value={dimension.score!.value}
              note={dimension.score!.value !== null ? dataNote(dimension.score!, '项指标') : null} />
          ))}
        </div>
        <div style={{ flex: '1 1 360px', minWidth: 0, borderLeft: '1px solid var(--border)', paddingLeft: 20 }}>
          {panel('overall', <>
            <DetailHead label="总体可靠性" value={summary.reliability.value}>
              {scored.map(dimension => (
                <p key={dimension.key}><strong>{dimension.label}</strong>　{dimension.explain}。</p>
              ))}
              <p>{RELIABILITY_HELP}</p>
            </DetailHead>
            <p className="m-0 text-sm leading-relaxed text-foreground-secondary">{RELIABILITY_EXPLAIN}</p>
          </>)}
          {summary.dimensions.filter(dimension => dimension.listed).map(dimension => panel(dimension.key, <>
            <DetailHead label={dimension.label} value={dimension.score?.value ?? null}
              helpTitle={dimension.key === 'robustness' ? '什么是扰动' : undefined}>
              {dimension.key === 'robustness' ? <>
                <p>扰动是在 Agent 执行任务时故意制造的小意外，比如让工具报错，或改变工具结果的格式。</p>
                <p className="font-semibold">每种扰动的鲁棒性怎么算</p>
                <FormulaHelp label={dimension.label} formula={ROBUSTNESS_FORMULA}>
                  <dt><code>A</code></dt>
                  <dd>同一组题加扰动后的平均答对率</dd>
                  <dt><code>B</code></dt>
                  <dd>这组题不加扰动时的平均答对率</dd>
                  <dt><code>r</code></dt>
                  <dd>扰动后保留的正常表现比例</dd>
                </FormulaHelp>
                <p>用 A 除以 B，最高记为 100%。</p>
              </> : <>
                <p>{dimension.explain}。</p>
                {dimension.key === 'consistency' && (
                  <FormulaHelp label={dimension.label} formula={CONSISTENCY_FORMULA}>
                    <dt><code>{dimension.symbol}</code></dt>
                    <dd>一致性得分</dd>
                    {dimension.metrics.filter(metric => metric.aggregate).map(metric => (
                      <Fragment key={metric.name}>
                        <dt><code>{metric.name}</code></dt>
                        <dd>{metric.title}</dd>
                      </Fragment>
                    ))}
                    <dt><code>M</code></dt>
                    <dd>取平均值</dd>
                  </FormulaHelp>
                )}
                <p>{dimension.help}</p>
              </>}
            </DetailHead>
            <div className="overflow-x-auto">
              <MetricTable dimension={dimension} summary={summary} />
            </div>
          </>))}
        </div>
      </div>
    </section>
  );
}

/** 运行列表中的证据标记：合格、不合格（附原因）或无证据。 */
export function ReliabilityEvidenceBadge({ condition, evidence }: {
  condition: string;
  evidence: { strict: boolean; applied: number; failedChecks: { check: string }[] } | null;
}) {
  if (!evidence) return <span style={{ color: 'var(--foreground-muted)' }}>无证据</span>;
  if (evidence.strict && (condition === 'normal' || evidence.applied > 0)) return <span style={{ color: 'var(--success, var(--accent))' }}>合格</span>;
  const reason = condition !== 'normal' && !evidence.applied ? EXCLUSION_LABELS.not_applied : evidence.failedChecks[0]?.check || '证据不完整';
  return <span style={{ color: 'var(--warning, var(--error))' }} title={evidence.failedChecks.map(item => item.check).join('\n')}>不合格：{reason}</span>;
}

/** 用例详情中的可靠性证据摘要；证据文件（hooks.jsonl、summary.json）在下方证据列表中查看。 */
export function ReliabilityEvidenceCard({ reliability }: {
  reliability: {
    condition: string; class: string | null; repeat: number;
    evidence: { strict: boolean; decided: number; applied: number; modelFeedbackConfirmed: number;
      failedChecks: { check: string; detail: string }[]; tools: string[] | null;
      agentSeconds: number | null } | null;
  };
}) {
  const evidence = reliability.evidence;
  const item = (label: string, value: string) => (
    <div style={{ padding: '6px 10px', border: '1px solid var(--border)', borderRadius: 8 }}>
      <div style={{ fontSize: 10, color: 'var(--foreground-muted)' }}>{label}</div>
      <b style={{ fontSize: 12 }}>{value}</b>
    </div>
  );
  return (
    <div aria-label="可靠性证据" style={{ display: 'grid', gap: 8, margin: '8px 0' }}>
      <div style={{ fontSize: 12, fontWeight: 700 }}>
        可靠性证据 · {reliability.condition}{reliability.class ? ` · ${reliability.class}` : ''} · 第 {reliability.repeat} 次
        <span style={{ marginLeft: 8, fontWeight: 400 }}><ReliabilityEvidenceBadge condition={reliability.condition} evidence={evidence} /></span>
      </div>
      {evidence ? <>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {item('决定', String(evidence.decided))}
          {item('施加', String(evidence.applied))}
          {item('模型确认', String(evidence.modelFeedbackConfirmed))}
          {item('答题耗时', evidence.agentSeconds === null ? '—' : `${evidence.agentSeconds.toFixed(1)} 秒`)}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--foreground-secondary)', overflowWrap: 'anywhere' }}>
          工具序列：{evidence.tools === null ? '无轨迹' : evidence.tools.length ? evidence.tools.join(' → ') : '无工具调用'}
        </div>
        {evidence.failedChecks.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, color: 'var(--warning, var(--error))' }}>
            {evidence.failedChecks.map(check => <li key={check.check}>{check.check}{check.detail ? `：${check.detail}` : ''}</li>)}
          </ul>
        )}
      </> : <div style={{ fontSize: 11.5, color: 'var(--foreground-muted)' }}>本次运行没有回传证据，按「评分无效」统计。</div>}
    </div>
  );
}

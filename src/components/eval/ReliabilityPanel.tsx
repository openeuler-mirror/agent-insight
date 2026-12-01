// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

// Harbor 可靠性评测结果区块：左边选、右边看。
// - 左边：总体可靠性大数字，下面一根分段条——每个维度一段，每段最多占 1/n，按该维度得分填充，
//   所以整根条填满的比例就是总体可靠性（维度分数的平均）。各维度和正确率（额外参考）是可点击的行。
// - 右边：所选项的详情——怎么算、各项指标（名称、得分、含义），鲁棒性附各扰动条件，正确率附各条件的正确率。
// 维度、指标、名称与说明都来自指标注册表（src/lib/benchmark/reliability/），这里不写死指标；代号和口径在悬浮提示里。
// 点击条件或未计入原因会按条件筛选下方的运行列表。
import { useState } from 'react';
import { ACCURACY_EXPLAIN, ACCURACY_HELP, RELIABILITY_EXPLAIN, RELIABILITY_HELP, type ConditionSummary, type DimensionSummary,
  type ExclusionReason, type MetricSummary, type MetricValue, type ReliabilitySummary } from '@/lib/benchmark/reliability-metrics';
import { CLASS_COPY, PERTURBATION_EXPLAIN, reliabilityConditionLabel } from '@/components/eval/ReliabilityClassPicker';

export type ReliabilityFilter = { condition?: string; class?: string };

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

/** 左边的一行：色块、名称、得分、一句说明；选中时高亮。 */
function NavRow({ id, selected, onSelect, swatch, label, value, explain, note }: {
  id: View; selected: boolean; onSelect: (view: View) => void; swatch?: string;
  label: string; value: number | null; explain: string; note?: string | null;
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
      <span style={{ gridColumn: '2 / -1', fontSize: 11.5, ...muted }}>{explain}</span>
      {note && <span style={{ gridColumn: '2 / -1', fontSize: 11.5, color: 'var(--warning, var(--foreground-secondary))' }}>{note}</span>}
    </button>
  );
}

const cell: React.CSSProperties = { padding: '7px 10px', borderTop: '1px solid var(--border)', textAlign: 'left', verticalAlign: 'top' };
const head: React.CSSProperties = { padding: '6px 10px', fontWeight: 600, textAlign: 'left', whiteSpace: 'nowrap', ...muted };
const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 12.5 };
const caption: React.CSSProperties = { fontSize: 13, fontWeight: 700, margin: '4px 0' };

function MetricTable({ dimension }: { dimension: DimensionSummary }) {
  return (
    <table aria-label={`${dimension.label}各项指标`} style={table}>
      <thead><tr><th style={head}>指标</th><th style={head}>得分</th><th style={head}>含义</th></tr></thead>
      <tbody>
        {dimension.metrics.map((metric: MetricSummary) => {
          const note = dataNote(metric, '道题');
          return (
            <tr key={metric.name} title={`${metric.name}：${metric.help}${note ? '\n' + note : ''}`}>
              <td style={cell}>{dimension.key === 'robustness' ? `遇到「${classLabel(metric.name)}」` : metric.title}</td>
              <td style={{ ...cell, fontWeight: 600, whiteSpace: 'nowrap' }}>{metric.value === null ? <span style={muted}>暂无</span> : pct(metric.value)}</td>
              <td style={{ ...cell, ...secondary }}>
                {metric.explain}
                {metric.value === null && note && <span style={{ display: 'block', fontSize: 11.5, ...muted }}>{note}</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ConditionName({ name, onFilter }: { name: string; onFilter: (filter: ReliabilityFilter) => void }) {
  return (
    <button type="button" onClick={() => onFilter({ condition: name })} title="按此条件筛选运行列表"
      style={{ background: 'none', border: 0, padding: 0, color: 'var(--accent)', cursor: 'pointer', textAlign: 'left', font: 'inherit' }}>
      {reliabilityConditionLabel(name)}
    </button>
  );
}

function ConditionRow({ row, onFilter }: { row: ConditionSummary; onFilter: (filter: ReliabilityFilter) => void }) {
  const reasons = (Object.keys(EXCLUSION_LABELS) as ExclusionReason[]).filter(key => row.excluded[key] > 0);
  return (
    <tr title={`${row.name}${row.class ? ' · ' + classLabel(row.class) : ''}`}>
      <td style={cell}><ConditionName name={row.name} onFilter={onFilter} /></td>
      <td style={cell}>{pct(row.accuracy)}</td>
      <td style={{ ...cell, fontWeight: 600 }} title={row.ratio === null ? row.reason || undefined : undefined}>
        {row.ratio === null ? <span style={{ fontWeight: 400, ...muted }}>无法计算</span> : pct(row.ratio)}
      </td>
      <td style={cell}>
        {row.counted}/{row.slots}
        {reasons.map(key => (
          <button key={key} type="button" onClick={() => onFilter({ condition: row.name })} title="按此条件筛选运行列表"
            style={{ marginLeft: 8, background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: 11.5, ...muted }}>
            {EXCLUSION_LABELS[key]} {row.excluded[key]}
          </button>
        ))}
      </td>
    </tr>
  );
}

function ConditionTable({ summary, onFilter }: { summary: ReliabilitySummary; onFilter: (filter: ReliabilityFilter) => void }) {
  return (
    <>
      <div style={caption}>各扰动条件</div>
      <div style={{ fontSize: 12, marginBottom: 4, ...muted }}>
        保持率 = 扰动后正确率 ÷ 正常时正确率，越接近 100% 越不受这种扰动影响。
        计入次数 = 确认扰动送到了模型的运行 / 总运行，没计入的原因写在后面，点击可筛选。
      </div>
      <div className="overflow-x-auto">
        <table aria-label="按条件明细" style={table}>
          <thead><tr>{['条件', '正确率', '保持率', '计入次数'].map(label => <th key={label} style={head}>{label}</th>)}</tr></thead>
          <tbody>
            <tr>
              <td style={cell}><ConditionName name="normal" onFilter={onFilter} /></td>
              <td style={cell}>{pct(summary.accuracy.byCondition.normal ?? null)}</td>
              <td style={cell} colSpan={2} />
            </tr>
            {summary.conditions.map(row => <ConditionRow key={row.name} row={row} onFilter={onFilter} />)}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** 鲁棒性详情里的"什么是扰动"：白话定义，加上本次测试的每类扰动的说明和例子。 */
function PerturbationIntro({ classes }: { classes: string[] }) {
  return (
    <div aria-label="什么是扰动" style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--background-secondary)',
      fontSize: 12.5, display: 'grid', gap: 6 }}>
      <div><b>什么是扰动？</b><span style={secondary}>{PERTURBATION_EXPLAIN}</span></div>
      {classes.map(key => {
        const copy = CLASS_COPY[key];
        return (
          <div key={key}>
            <b>{classLabel(key)}</b>
            {copy && <span style={secondary}>：{copy.description}</span>}
            {copy && <span style={{ display: 'block', ...muted }}>例如：{copy.example}</span>}
          </div>
        );
      })}
    </div>
  );
}

/** 右边详情的标题：名称、得分、一句说明，悬浮显示口径。 */
function DetailHead({ label, value, explain, help, note }: { label: string; value: number | null; explain: string; help: string; note?: string | null }) {
  return (
    <div title={help} style={{ display: 'grid', gap: 2 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
        <span style={{ fontSize: 15, fontWeight: 700 }}>{label}</span>
        <span style={{ fontSize: 20, fontWeight: 600 }}>{pct(value)}</span>
      </div>
      <div style={{ fontSize: 12.5, ...secondary }}>{explain}</div>
      {note && <div style={{ fontSize: 12, color: 'var(--warning, var(--foreground-secondary))' }}>{note}</div>}
    </div>
  );
}

export function ReliabilityPanel({ summary, filter, onFilter }: {
  summary: ReliabilitySummary;
  filter: ReliabilityFilter;
  onFilter: (filter: ReliabilityFilter) => void;
}) {
  const [view, setView] = useState<View>('overall');
  const conditions = ['normal', ...Object.keys(summary.config.conditions)];
  const scored = summary.dimensions.filter(dimension => dimension.inReliability && dimension.score);
  const missing = scored.filter(dimension => dimension.score!.value === null).map(dimension => dimension.label);
  const overallNote = summary.reliability.value === null ? '各维度都还没有可用的结果'
    : summary.reliability.partial ? `只算了${scored.filter(d => d.score!.value !== null).map(d => d.label).join('、')}，${missing.join('、')}暂无数据` : null;
  const panel = (id: View, children: React.ReactNode) => (
    <div key={id} role="tabpanel" id={`reliability-view-${id}`} aria-labelledby={`reliability-tab-${id}`} hidden={view !== id}
      style={{ display: view === id ? 'grid' : 'none', gap: 10, alignContent: 'start' }}>{children}</div>
  );
  return (
    <section aria-label="可靠性" className="reliability-panel"
      style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', borderRadius: 10, padding: 16,
        marginBottom: 14, display: 'grid', gap: 12 }}>
      <style>{SERIES_CSS}</style>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>可靠性</h3>
        <span style={{ fontSize: 12, ...muted }} title={PERTURBATION_EXPLAIN}>
          扰动：{summary.config.classes.map(classLabel).join('、')} · 每题正常 {summary.config.baselineRepeats} 次、每种扰动 {summary.config.perturbedRepeats} 次
        </span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'stretch' }}>
        <div role="tablist" aria-label="可靠性指标" aria-orientation="vertical"
          style={{ flex: '0 1 280px', minWidth: 0, display: 'grid', gap: 4, alignContent: 'start' }}>
          <button type="button" role="tab" id="reliability-tab-overall" aria-selected={view === 'overall'} aria-controls="reliability-view-overall"
            aria-label={`总体可靠性 ${pct(summary.reliability.value)}`} onClick={() => setView('overall')} title={RELIABILITY_HELP}
            style={{ display: 'grid', gap: 6, textAlign: 'left', padding: '10px', borderRadius: 8, cursor: 'pointer', font: 'inherit', color: 'inherit',
              border: `1px solid ${view === 'overall' ? 'var(--primary)' : 'transparent'}`,
              background: view === 'overall' ? 'color-mix(in srgb, var(--primary) 8%, transparent)' : 'none' }}>
            <span style={{ fontSize: 12, ...muted }}>总体可靠性</span>
            <span style={{ fontSize: 30, fontWeight: 650, lineHeight: 1.1 }}>{pct(summary.reliability.value)}</span>
            <CompositionBar dimensions={scored} />
            <span style={{ fontSize: 11.5, ...muted }}>{RELIABILITY_EXPLAIN}</span>
            {overallNote && <span style={{ fontSize: 11.5, color: 'var(--warning, var(--foreground-secondary))' }}>{overallNote}</span>}
          </button>
          {scored.map((dimension, index) => (
            <NavRow key={dimension.key} id={dimension.key} selected={view === dimension.key} onSelect={setView} swatch={seriesColor(index)}
              label={dimension.label} value={dimension.score!.value} explain={dimension.explain}
              note={dimension.score!.value !== null ? dataNote(dimension.score!, '项指标') : null} />
          ))}
          <div style={{ borderTop: '1px solid var(--border)', margin: '4px 0 0', padding: '6px 10px 0', fontSize: 11, ...muted }}>额外参考（不计入可靠性）</div>
          <NavRow id="accuracy" selected={view === 'accuracy'} onSelect={setView}
            label="正确率" value={summary.accuracy.overall} explain={ACCURACY_EXPLAIN} />
        </div>
        <div style={{ flex: '1 1 360px', minWidth: 0, borderLeft: '1px solid var(--border)', paddingLeft: 20 }}>
          {panel('overall', <>
            <DetailHead label="总体可靠性" value={summary.reliability.value} explain={RELIABILITY_EXPLAIN} help={RELIABILITY_HELP} note={overallNote} />
            <div style={{ fontSize: 12.5, ...secondary, display: 'grid', gap: 6 }}>
              <p style={{ margin: 0 }}>
                怎么算：{scored.map(dimension => dimension.label).join(' 和 ')}各占一份，取平均。
                左边的横条分成 {scored.length} 段，每段代表一个维度，填满多少就是该维度的得分，所以整根条填满的比例就是总体可靠性。
              </p>
              <p style={{ margin: 0 }}>鲁棒性怎么测：我们故意给 Agent 制造小意外（叫作“扰动”），比如让 API 执行异常、或把工具结果换个格式，再看它的正确率掉了多少。点击左边的鲁棒性可以看到具体例子。</p>
              <p style={{ margin: 0 }}>正确率不计入可靠性：可靠性看的是表现稳不稳、抗不抗干扰，答对多少单独看正确率。</p>
            </div>
            <table aria-label="各维度得分" style={table}>
              <thead><tr><th style={head}>维度</th><th style={head}>得分</th><th style={head}>含义</th></tr></thead>
              <tbody>
                {scored.map((dimension, index) => (
                  <tr key={dimension.key}>
                    <td style={cell}>
                      <button type="button" onClick={() => setView(dimension.key)} title="查看这一维度的详情"
                        style={{ background: 'none', border: 0, padding: 0, color: 'var(--accent)', cursor: 'pointer', font: 'inherit' }}>
                        <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, marginRight: 6, background: seriesColor(index) }} />
                        {dimension.label}
                      </button>
                    </td>
                    <td style={{ ...cell, fontWeight: 600 }}>{dimension.score!.value === null ? <span style={muted}>暂无</span> : pct(dimension.score!.value)}</td>
                    <td style={{ ...cell, ...secondary }}>{dimension.explain}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>)}
          {summary.dimensions.filter(dimension => dimension.listed).map(dimension => panel(dimension.key, <>
            <DetailHead label={dimension.label} value={dimension.score?.value ?? null} explain={dimension.explain} help={dimension.help}
              note={dimension.score ? dataNote(dimension.score, '项指标') : null} />
            {dimension.key === 'robustness' && <PerturbationIntro classes={summary.config.classes} />}
            <div className="overflow-x-auto"><MetricTable dimension={dimension} /></div>
            {dimension.key === 'robustness' && <ConditionTable summary={summary} onFilter={onFilter} />}
          </>))}
          {panel('accuracy', <>
            <DetailHead label="正确率" value={summary.accuracy.overall} explain={ACCURACY_EXPLAIN} help={ACCURACY_HELP} />
            <div style={{ fontSize: 12.5, ...secondary }}>正常对照是不加扰动时的正确率，其余各行是加了对应扰动后的正确率。只统计评分有效的运行。</div>
            <table aria-label="各条件正确率" style={table}>
              <thead><tr><th style={head}>条件</th><th style={head}>正确率</th></tr></thead>
              <tbody>
                {conditions.map(name => (
                  <tr key={name}>
                    <td style={cell}><ConditionName name={name} onFilter={onFilter} /></td>
                    <td style={cell}>{pct(summary.accuracy.byCondition[name] ?? null)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>)}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
        <span style={muted}>筛选下方运行：</span>
        <select aria-label="按条件筛选" value={filter.condition || ''}
          onChange={event => onFilter(event.target.value ? { condition: event.target.value } : {})}>
          <option value="">全部条件</option>
          {conditions.map(name => <option key={name} value={name}>{reliabilityConditionLabel(name)}</option>)}
        </select>
        <select aria-label="按大类筛选" value={filter.class || ''}
          onChange={event => onFilter(event.target.value ? { class: event.target.value } : {})}>
          <option value="">全部扰动类型</option>
          {summary.config.classes.map(name => <option key={name} value={name}>{classLabel(name)}</option>)}
        </select>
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

// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

// Harbor 可靠性评测结果区块：左边选、右边看。
// - 左边：总体可靠性大数字，下面一根分段条——每个维度一段，每段最多占 1/n，按该维度得分填充，
//   所以整根条填满的比例就是总体可靠性（维度分数的平均）。各维度和正确率（额外参考）是可点击的行。
// - 右边：所选项的详情——怎么算、各项指标（名称、得分、含义），鲁棒性附扰动定义与各扰动条件，正确率附各条件的正确率。
//   左边已写的一句话说明和数据提示，右边不再重复。
// 维度、指标、名称与说明都来自指标注册表（src/lib/benchmark/reliability/），这里不写死指标；代号和口径在悬浮提示里。
import { useState } from 'react';
import { ACCURACY_EXPLAIN, ACCURACY_HELP, RELIABILITY_EXPLAIN, RELIABILITY_HELP, type ConditionSummary, type DimensionSummary,
  type ExclusionReason, type MetricSummary, type MetricValue, type ReliabilitySummary } from '@/lib/benchmark/reliability-metrics';
import { CLASS_COPY, PERTURBATION_EXPLAIN, reliabilityConditionLabel } from '@/components/eval/ReliabilityClassPicker';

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

/** 一次或多次运行的对错：只有 1 次写答对/答错，多次写答对几次；没有结果返回 null。 */
function Answered({ correct, total }: { correct: number; total: number }) {
  if (total === 0) return <span style={muted}>—</span>;
  if (total === 1) return correct ? <span style={{ color: 'var(--success, var(--accent))' }}>✓ 答对</span>
    : <span style={{ color: 'var(--error)' }}>✗ 答错</span>;
  return <span>答对 {correct} / {total} 次</span>;
}

/** 和基准运行相比有没有受影响（r = min(1, 扰动后 ÷ 基准)）。 */
function impact(ratio: number): string {
  if (ratio >= 1) return '没受影响';
  if (ratio <= 0) return '受影响：基准能答对，扰动后答错了';
  return `部分受影响：只保住了基准正确率的 ${pct(ratio)}`;
}

function MetricTable({ dimension }: { dimension: DimensionSummary }) {
  return (
    <table aria-label={`${dimension.label}各项指标`} style={table}>
      <thead><tr><th style={head}>指标</th><th style={head}>得分</th><th style={head}>含义</th></tr></thead>
      <tbody>
        {dimension.metrics.map((metric: MetricSummary) => {
          const note = dataNote(metric, '道题');
          return (
            <tr key={metric.name} title={`${metric.name}：${metric.help}${note ? '\n' + note : ''}`}>
              <td style={cell}>{metric.title}</td>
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

/** 鲁棒性按扰动大类看分数：这一类扰动下还能保住多少正确率；运行出现异常的扰动单独写明。 */
function ClassTable({ dimension, summary }: { dimension: DimensionSummary; summary: ReliabilitySummary }) {
  return (
    <table aria-label="各扰动类型结果" style={table}>
      <thead><tr><th style={head}>扰动类型</th><th style={head}>鲁棒性</th><th style={head}>是什么</th></tr></thead>
      <tbody>
        {dimension.metrics.map((metric: MetricSummary) => {
          const rows = summary.conditions.filter(row => row.class === metric.name);
          const abnormal = rows.filter(row => row.counted === 0 && row.slots > row.excluded.pending).length;
          const copy = CLASS_COPY[metric.name];
          return (
            <tr key={metric.name} title={`${metric.name}：${metric.help}`}>
              <td style={{ ...cell, whiteSpace: 'nowrap' }}>{classLabel(metric.name)}</td>
              <td style={{ ...cell, fontWeight: 600 }}>
                {metric.value === null ? <span style={{ fontWeight: 400, ...muted }}>暂无</span> : pct(metric.value)}
                {abnormal > 0 && (
                  <span style={{ display: 'block', fontSize: 11.5, fontWeight: 400, ...muted }}>
                    {abnormal === rows.length ? `${rows.length} 种扰动的运行都出现异常` : `${rows.length} 种扰动中 ${abnormal} 种运行出现异常`}
                  </span>
                )}
              </td>
              <td style={{ ...cell, ...secondary }}>
                {copy ? <>
                  {copy.description}
                  <span style={{ display: 'block', fontSize: 11.5, ...muted }}>例如：{copy.example}</span>
                </> : metric.explain}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ConditionRow({ row }: { row: ConditionSummary }) {
  const reasons = (Object.keys(EXCLUSION_LABELS) as ExclusionReason[]).filter(key => row.excluded[key] > 0);
  return (
    <tr title={`${row.name}${row.class ? ' · ' + classLabel(row.class) : ''}`}>
      <td style={cell}>
        {reliabilityConditionLabel(row.name)}
        {row.class && <span style={{ display: 'block', fontSize: 11, ...muted }}>{classLabel(row.class)}</span>}
      </td>
      <td style={cell}><Answered correct={row.countedCorrect} total={row.counted} /></td>
      <td style={{ ...cell, ...secondary }}>
        {row.ratio !== null ? impact(row.ratio)
          : row.counted === 0 ? (reasons.length === 1 && reasons[0] === 'pending' ? EXCLUSION_LABELS.pending
            : `运行异常：${reasons.filter(key => key !== 'pending').map(key => EXCLUSION_LABELS[key]).join('、') || '没有结果'}`)
            : row.reason}
      </td>
    </tr>
  );
}

function ConditionTable({ summary }: { summary: ReliabilitySummary }) {
  const normal = summary.accuracy.runs.normal ?? { correct: 0, total: 0 };
  return (
    <>
      <div style={caption}>每种扰动的结果</div>
      <div style={{ fontSize: 12, marginBottom: 4, ...muted }}>
        每种扰动在每道题上只跑 1 次，直接看扰动后有没有答对、和基准运行比有没有受影响。
        运行出现异常的扰动（例如模型没读到改动）会写明原因，不影响鲁棒性分数。
      </div>
      <div style={{ fontSize: 12.5, marginBottom: 4 }}>基准运行（不加扰动）：<Answered correct={normal.correct} total={normal.total} /></div>
      <div className="overflow-x-auto">
        <table aria-label="按条件明细" style={table}>
          <thead><tr>{['扰动', '扰动后', '和基准运行比'].map(label => <th key={label} style={head}>{label}</th>)}</tr></thead>
          <tbody>{summary.conditions.map(row => <ConditionRow key={row.name} row={row} />)}</tbody>
        </table>
      </div>
    </>
  );
}

/** 鲁棒性详情开头的"什么是扰动"：一句白话定义；每类扰动的说明和例子写在下面指标表的"含义"列。 */
function PerturbationIntro() {
  return (
    <div aria-label="什么是扰动" style={{ padding: '8px 12px', borderRadius: 8, background: 'var(--background-secondary)', fontSize: 12.5 }}>
      <b>什么是扰动？</b><span style={secondary}>{PERTURBATION_EXPLAIN}</span>
    </div>
  );
}

/** 右边详情的标题：名称和得分。一句话说明和数据提示已在左边，这里不重复；口径悬浮显示。 */
function DetailHead({ label, value, help }: { label: string; value: number | null; help: string }) {
  return (
    <div title={help} style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
      <span style={{ fontSize: 15, fontWeight: 700 }}>{label}</span>
      <span style={{ fontSize: 20, fontWeight: 600 }}>{pct(value)}</span>
    </div>
  );
}

/** @param initialView 初始选中的项：overall、维度 key 或 accuracy，默认 overall。 */
export function ReliabilityPanel({ summary, initialView = 'overall' }: { summary: ReliabilitySummary; initialView?: string }) {
  const [view, setView] = useState<View>(initialView);
  const scored = summary.dimensions.filter(dimension => dimension.inReliability && dimension.score);
  const missing = scored.filter(dimension => dimension.score!.value === null).map(dimension => dimension.label);
  const overallNote = summary.reliability.value === null ? '各维度都还没有可用的结果'
    : summary.reliability.partial ? `只算了${scored.filter(d => d.score!.value !== null).map(d => d.label).join('、')}，${missing.join('、')}暂无数据` : null;
  // 只渲染选中的详情，卡片高度随内容变化，不留空白。
  const panel = (id: View, children: React.ReactNode) => view === id && (
    <div key={id} role="tabpanel" id={`reliability-view-${id}`} aria-labelledby={`reliability-tab-${id}`}
      style={{ display: 'grid', gap: 10, alignContent: 'start', minWidth: 0 }}>
      {children}
    </div>
  );
  return (
    <section aria-label="可靠性" className="reliability-panel"
      style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', borderRadius: 10, padding: 16,
        marginBottom: 14, display: 'grid', gap: 12 }}>
      <style>{SERIES_CSS}</style>
      <h3 style={{ margin: 0, fontSize: 14 }}>可靠性</h3>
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
            <DetailHead label="总体可靠性" value={summary.reliability.value} help={RELIABILITY_HELP} />
            <div style={{ fontSize: 12.5, ...secondary, display: 'grid', gap: 6 }}>
              <p style={{ margin: 0 }}>
                怎么算：{scored.map(dimension => dimension.label).join(' 和 ')}各占一份，取平均。
                左边的横条分成 {scored.length} 段，每段代表一个维度，填满多少就是该维度的得分，所以整根条填满的比例就是总体可靠性。
              </p>
              <p style={{ margin: 0 }}>正确率不计入可靠性：可靠性看的是表现稳不稳、抗不抗干扰，答对多少单独看正确率。</p>
            </div>
          </>)}
          {summary.dimensions.filter(dimension => dimension.listed).map(dimension => panel(dimension.key, <>
            <DetailHead label={dimension.label} value={dimension.score?.value ?? null} help={dimension.help} />
            {dimension.key === 'robustness' && <PerturbationIntro />}
            <div className="overflow-x-auto">
              {dimension.key === 'robustness' ? <ClassTable dimension={dimension} summary={summary} /> : <MetricTable dimension={dimension} />}
            </div>
            {dimension.key === 'robustness' && <ConditionTable summary={summary} />}
          </>))}
          {panel('accuracy', <>
            <DetailHead label="正确率" value={summary.accuracy.overall} help={ACCURACY_HELP} />
            <div style={{ fontSize: 12.5, ...secondary }}>每次运行是否答对。基准运行和基准复测都不加扰动，其余各行加了对应的扰动。</div>
            <table aria-label="各条件是否答对" style={table}>
              <thead><tr><th style={head}>运行</th><th style={head}>结果</th></tr></thead>
              <tbody>
                {summary.accuracy.baselineRuns.map(run => (
                  <tr key={`normal-${run.repeat}`}>
                    <td style={cell}>{reliabilityConditionLabel('normal', run.repeat)}</td>
                    <td style={cell}><Answered correct={run.correct} total={run.total} /></td>
                  </tr>
                ))}
                {Object.keys(summary.config.conditions).map(name => {
                  const runs = summary.accuracy.runs[name] ?? { correct: 0, total: 0 };
                  return (
                    <tr key={name}>
                      <td style={cell}>
                        {reliabilityConditionLabel(name)}
                        <span style={{ display: 'block', fontSize: 11, ...muted }}>{classLabel(summary.config.conditions[name])}</span>
                      </td>
                      <td style={cell}><Answered correct={runs.correct} total={runs.total} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>)}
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

// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

// Harbor 可靠性评测结果区块，面向不熟悉评测细节的读者：
// - 顶部是总体可靠性、各维度分数与正确率，每项都有进度条和一句一直显示的通俗说明；数据不全时用文字说明；
// - 展开后按维度列出各项指标（通俗名称、代号、进度条、说明、基于几道题），以及用大白话表头的按条件明细。
// 维度、指标、名称与说明都来自指标注册表（src/lib/benchmark/reliability/），这里不写死指标；计算口径在悬浮提示中。
// 点击条件或未计入原因会按条件筛选下方的运行列表。
import { ACCURACY_EXPLAIN, ACCURACY_HELP, RELIABILITY_EXPLAIN, RELIABILITY_HELP, type ConditionSummary, type DimensionSummary,
  type ExclusionReason, type MetricSummary, type MetricValue, type ReliabilitySummary } from '@/lib/benchmark/reliability-metrics';
import { CLASS_COPY, reliabilityConditionLabel } from '@/components/eval/ReliabilityClassPicker';

export type ReliabilityFilter = { condition?: string; class?: string };

/** 扰动运行没有计入鲁棒性的原因，结果页与证据标记共用同一套说法。 */
export const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  pending: '还没跑完', not_accepted: '评分无效', hook_failed: '扰动服务失联', not_applied: '扰动没有施加', feedback_unconfirmed: '模型没读到改动',
};

const pct = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);
const muted: React.CSSProperties = { color: 'var(--foreground-muted)' };
const classLabel = (key: string) => CLASS_COPY[key]?.label ?? key;

/** 0～1 的值画成一条进度条：浅色轨道与填充同一色系，不按分数涂红黄绿（没有公认的好坏分界）。 */
function Meter({ value, label }: { value: number | null; label: string }) {
  const width = value === null ? 0 : Math.max(0, Math.min(1, value)) * 100;
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.round(width)}
      style={{ height: 6, borderRadius: 999, background: 'color-mix(in srgb, var(--primary) 14%, transparent)', overflow: 'hidden' }}>
      <div style={{ width: `${width}%`, height: '100%', borderRadius: 999, background: 'var(--primary)' }} />
    </div>
  );
}

/** 用文字说明数据是否完整：没有值时给出原因，只有部分题目有数据时给出比例。 */
function dataNote(metric: MetricValue, unit: string): string | null {
  if (metric.value === null) return metric.reason ? `暂无数据：${metric.reason}` : '暂无数据';
  if (metric.observed < metric.required) return `数据不全：只有 ${metric.observed}/${metric.required} ${unit}有数据`;
  return null;
}

function Tile({ label, code, value, explain, help, note }: {
  label: string; code?: string | null; value: number | null; explain: string; help: string; note: string | null;
}) {
  return (
    <div title={help} style={{ flex: '1 1 200px', minWidth: 0, padding: '12px 14px', border: '1px solid var(--border)', borderRadius: 10,
      display: 'grid', gap: 6, alignContent: 'start' }}>
      <div style={{ fontSize: 12, ...muted }}>
        {label}{code && <span style={{ marginLeft: 6, fontSize: 11 }}>{code}</span>}
      </div>
      <div style={{ fontSize: 26, fontWeight: 600, lineHeight: 1.1 }}>{pct(value)}</div>
      <Meter value={value} label={label} />
      <div style={{ fontSize: 12, color: 'var(--foreground-secondary)' }}>{explain}</div>
      {note && <div style={{ fontSize: 11.5, ...muted }}>{note}</div>}
    </div>
  );
}

function MetricRow({ metric, title }: { metric: MetricSummary; title: string }) {
  const note = dataNote(metric, '道题');
  return (
    <div title={metric.help} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: '4px 12px', padding: '10px 0',
      borderTop: '1px solid var(--border)' }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>
        {title}<span style={{ marginLeft: 6, fontSize: 11, fontWeight: 400, ...muted }}>{metric.name}</span>
      </div>
      <div style={{ fontSize: 13, fontWeight: 600, textAlign: 'right' }}>{pct(metric.value)}</div>
      <div style={{ gridColumn: '1 / -1' }}><Meter value={metric.value} label={title} /></div>
      <div style={{ gridColumn: '1 / -1', fontSize: 12, color: 'var(--foreground-secondary)' }}>
        {metric.explain}
        {note ? <span style={{ marginLeft: 6, ...muted }}>{note}</span>
          : <span style={{ marginLeft: 6, ...muted }}>基于 {metric.observed} 道题</span>}
      </div>
    </div>
  );
}

function DimensionDetail({ dimension }: { dimension: DimensionSummary }) {
  return (
    <div aria-label={`${dimension.label}各项指标`} style={{ display: 'grid' }}>
      <div style={{ fontSize: 13, fontWeight: 700 }}>{dimension.label}</div>
      <div style={{ fontSize: 12, marginBottom: 4, ...muted }}>{dimension.explain}</div>
      {dimension.metrics.map(metric => (
        <MetricRow key={metric.name} metric={metric}
          title={dimension.key === 'robustness' ? `遇到「${classLabel(metric.name)}」` : metric.title} />
      ))}
    </div>
  );
}

const cell: React.CSSProperties = { padding: '8px 10px', borderTop: '1px solid var(--border)', verticalAlign: 'top' };

function ConditionName({ name, onFilter }: { name: string; onFilter: (filter: ReliabilityFilter) => void }) {
  return (
    <button type="button" onClick={() => onFilter({ condition: name })} title="按此条件筛选运行列表"
      style={{ background: 'none', border: 0, padding: 0, color: 'var(--accent)', cursor: 'pointer', textAlign: 'left' }}>
      {reliabilityConditionLabel(name)}
      <span style={{ display: 'block', fontSize: 11, fontFamily: 'var(--font-mono, monospace)', ...muted }}>{name}</span>
    </button>
  );
}

function ConditionRow({ row, onFilter }: { row: ConditionSummary; onFilter: (filter: ReliabilityFilter) => void }) {
  const reasons = (Object.keys(EXCLUSION_LABELS) as ExclusionReason[]).filter(key => row.excluded[key] > 0);
  return (
    <tr>
      <td style={cell}><ConditionName name={row.name} onFilter={onFilter} /></td>
      <td style={cell}>{row.class ? classLabel(row.class) : '—'}</td>
      <td style={cell}>{row.slots}</td>
      <td style={cell}>{row.counted}</td>
      <td style={cell}>{pct(row.accuracy)}</td>
      <td style={cell}>{pct(row.baseline)}</td>
      <td style={cell}>{pct(row.perturbed)}</td>
      <td style={cell}>
        {row.ratio === null
          ? <span style={muted} title={row.reason || undefined}>{row.reason ? '无法计算' : '—'}</span>
          : <b>{pct(row.ratio)}</b>}
        {row.ratio === null && row.reason && <span style={{ display: 'block', fontSize: 11, ...muted }}>{row.reason}</span>}
      </td>
      <td style={cell}>
        {reasons.length ? reasons.map(key => (
          <button key={key} type="button" onClick={() => onFilter({ condition: row.name })}
            style={{ margin: '0 6px 4px 0', background: 'none', border: '1px solid var(--border)', borderRadius: 10, padding: '0 8px',
              cursor: 'pointer', fontSize: 11 }}>
            {EXCLUSION_LABELS[key]} {row.excluded[key]}
          </button>
        )) : '—'}
      </td>
    </tr>
  );
}

export function ReliabilityPanel({ summary, filter, onFilter }: {
  summary: ReliabilitySummary;
  filter: ReliabilityFilter;
  onFilter: (filter: ReliabilityFilter) => void;
}) {
  const conditions = ['normal', ...Object.keys(summary.config.conditions)];
  const scored = summary.dimensions.filter(dimension => dimension.inReliability && dimension.score);
  const missing = scored.filter(dimension => dimension.score!.value === null).map(dimension => dimension.label);
  const overallNote = summary.reliability.value === null ? '暂无数据：各维度都还没有可用的结果'
    : summary.reliability.partial ? `只算了部分维度：${missing.join('、')}暂无数据` : null;
  return (
    <section aria-label="可靠性" style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 16, display: 'grid', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>可靠性</h3>
        <span style={{ fontSize: 12, ...muted }}>
          扰动类型：{summary.config.classes.map(classLabel).join('、')} · 每道题正常跑 {summary.config.baselineRepeats} 次，每种扰动各跑 {summary.config.perturbedRepeats} 次
        </span>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Tile label="总体可靠性" value={summary.reliability.value} explain={RELIABILITY_EXPLAIN} help={RELIABILITY_HELP} note={overallNote} />
        {scored.map(dimension => (
          <Tile key={dimension.key} label={dimension.label} code={dimension.symbol} value={dimension.score!.value}
            explain={dimension.explain} help={dimension.help} note={dataNote(dimension.score!, '项指标')} />
        ))}
        <Tile label="正确率" value={summary.accuracy.overall} explain={ACCURACY_EXPLAIN} help={ACCURACY_HELP} note={null} />
      </div>
      {/* 默认只展示综合指标；各项指标与按条件明细收在下拉里。 */}
      <details aria-label="各项指标与按条件明细">
        <summary style={{ cursor: 'pointer', fontSize: 12.5 }}>查看各项指标与按条件明细</summary>
        <div style={{ display: 'grid', gap: 18, marginTop: 12 }}>
          <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))' }}>
            {summary.dimensions.filter(dimension => dimension.listed).map(dimension => (
              <DimensionDetail key={dimension.key} dimension={dimension} />
            ))}
          </div>
          <div style={{ display: 'grid', gap: 6 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>按扰动条件看</div>
            <div style={{ fontSize: 12, ...muted }}>
              保持率 = 扰动后正确率 ÷ 正常时正确率（最高 100%），越接近 100%，说明 Agent 越不受这种扰动影响。
              只统计确认扰动已送到模型的运行（有效次数）；没算进去的运行列在最后一列，点击可筛选。
            </div>
            <div className="overflow-x-auto">
              <table aria-label="按条件明细" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ textAlign: 'left', ...muted }}>
                    {['条件', '扰动类型', '运行次数', '有效次数', '正确率', '正常时正确率', '扰动后正确率', '保持率', '没算进去的原因'].map(label => (
                      <th key={label} style={{ padding: '6px 10px', fontWeight: 600, whiteSpace: 'nowrap' }}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td style={cell}><ConditionName name="normal" onFilter={onFilter} /></td>
                    <td style={cell}>—</td>
                    <td style={cell} colSpan={2} />
                    <td style={cell}>{pct(summary.accuracy.byCondition.normal ?? null)}</td>
                    <td style={cell} colSpan={4} />
                  </tr>
                  {summary.conditions.map(row => <ConditionRow key={row.name} row={row} onFilter={onFilter} />)}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </details>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
        <label>运行列表按条件
          <select aria-label="按条件筛选" value={filter.condition || ''} style={{ marginLeft: 6 }}
            onChange={event => onFilter(event.target.value ? { condition: event.target.value } : {})}>
            <option value="">全部</option>
            {conditions.map(name => <option key={name} value={name}>{reliabilityConditionLabel(name)}</option>)}
          </select>
        </label>
        <label>按扰动类型
          <select aria-label="按大类筛选" value={filter.class || ''} style={{ marginLeft: 6 }}
            onChange={event => onFilter(event.target.value ? { class: event.target.value } : {})}>
            <option value="">全部</option>
            {summary.config.classes.map(name => <option key={name} value={name}>{classLabel(name)}</option>)}
          </select>
        </label>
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

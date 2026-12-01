// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

// Harbor 可靠性评测结果区块，力求一眼看懂：
// - 顶部一行四个数：总体可靠性、各维度分数、正确率，每个数下面一直显示一句通俗说明；计算口径在悬浮提示里；
// - 展开「查看明细」后是两张简单的表：各项指标（名称、得分、含义）与各扰动条件（正确率、保持率、计入次数），表头含义写在表上方。
// 维度、指标、名称与说明都来自指标注册表（src/lib/benchmark/reliability/），这里不写死指标。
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

/** 数据缺失或不全时的提示文字，没有问题时返回 null。 */
function dataNote(metric: MetricValue, unit: string): string | null {
  if (metric.value === null) return metric.reason ? `暂无数据：${metric.reason}` : '暂无数据';
  if (metric.observed < metric.required) return `只有 ${metric.observed}/${metric.required} ${unit}有数据`;
  return null;
}

/** 顶部的一个数：名称、数值、一句短说明；数据不全时短说明换成提示。 */
function Stat({ label, value, explain, help, note }: {
  label: string; value: number | null; explain: string; help: string; note: string | null;
}) {
  return (
    <div title={[help, note].filter(Boolean).join('\n')} style={{ flex: '1 1 140px', minWidth: 0, padding: '4px 16px' }}>
      <div style={{ fontSize: 12, ...muted }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.3 }}>{pct(value)}</div>
      <div style={{ fontSize: 11.5, ...muted }}>{explain}</div>
      {note && <div style={{ fontSize: 11.5, color: 'var(--warning, var(--foreground-secondary))' }}>{value === null ? note : `部分数据缺失：${note}`}</div>}
    </div>
  );
}

const cell: React.CSSProperties = { padding: '7px 10px', borderTop: '1px solid var(--border)', textAlign: 'left' };
const head: React.CSSProperties = { padding: '6px 10px', fontWeight: 600, textAlign: 'left', whiteSpace: 'nowrap', ...muted };
const caption: React.CSSProperties = { fontSize: 13, fontWeight: 700, marginBottom: 4 };

function MetricTable({ dimensions }: { dimensions: DimensionSummary[] }) {
  return (
    <table aria-label="各项指标" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
      <thead><tr><th style={head}>指标</th><th style={head}>得分</th><th style={head}>含义</th></tr></thead>
      <tbody>
        {dimensions.map(dimension => [
          <tr key={dimension.key}>
            <td colSpan={3} style={{ ...cell, fontWeight: 700, background: 'var(--background-secondary)' }}>
              {dimension.label}<span style={{ marginLeft: 8, fontWeight: 400, ...muted }}>{dimension.explain}</span>
            </td>
          </tr>,
          ...dimension.metrics.map((metric: MetricSummary) => {
            const note = dataNote(metric, '道题');
            return (
              <tr key={metric.name} title={`${metric.name}：${metric.help}${note ? '\n' + note : ''}`}>
                <td style={cell}>{dimension.key === 'robustness' ? `遇到「${classLabel(metric.name)}」` : metric.title}</td>
                <td style={{ ...cell, fontWeight: 600, whiteSpace: 'nowrap' }}>{metric.value === null ? <span style={muted}>暂无</span> : pct(metric.value)}</td>
                <td style={{ ...cell, color: 'var(--foreground-secondary)' }}>
                  {metric.explain}
                  {metric.value === null && note && <span style={{ display: 'block', fontSize: 11.5, ...muted }}>{note}</span>}
                </td>
              </tr>
            );
          }),
        ])}
      </tbody>
    </table>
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

function ConditionName({ name, onFilter }: { name: string; onFilter: (filter: ReliabilityFilter) => void }) {
  return (
    <button type="button" onClick={() => onFilter({ condition: name })} title="按此条件筛选运行列表"
      style={{ background: 'none', border: 0, padding: 0, color: 'var(--accent)', cursor: 'pointer', textAlign: 'left' }}>
      {reliabilityConditionLabel(name)}
    </button>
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
  const overallNote = summary.reliability.value === null ? '各维度都还没有可用的结果'
    : summary.reliability.partial ? `只算了部分维度：${missing.join('、')}暂无数据` : null;
  return (
    <section aria-label="可靠性" style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 16, display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>可靠性</h3>
        <span style={{ fontSize: 12, ...muted }}>
          扰动：{summary.config.classes.map(classLabel).join('、')} · 每题正常 {summary.config.baselineRepeats} 次、每种扰动 {summary.config.perturbedRepeats} 次
        </span>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', margin: '0 -16px' }}>
        <Stat label="总体可靠性" value={summary.reliability.value} explain={RELIABILITY_EXPLAIN} help={RELIABILITY_HELP} note={overallNote} />
        {scored.map(dimension => (
          <Stat key={dimension.key} label={dimension.label} value={dimension.score!.value}
            explain={dimension.explain} help={dimension.help} note={dataNote(dimension.score!, '项指标')} />
        ))}
        <Stat label="正确率" value={summary.accuracy.overall} explain={ACCURACY_EXPLAIN} help={ACCURACY_HELP} note={null} />
      </div>
      {/* 默认只展示综合指标；各项指标与按条件明细收在下拉里。 */}
      <details aria-label="各项指标与按条件明细">
        <summary style={{ cursor: 'pointer', fontSize: 12.5 }}>查看明细</summary>
        <div style={{ display: 'grid', gap: 16, marginTop: 10 }}>
          <div className="overflow-x-auto">
            <MetricTable dimensions={summary.dimensions.filter(dimension => dimension.listed)} />
          </div>
          <div>
            <div style={caption}>各扰动条件</div>
            <div style={{ fontSize: 12, marginBottom: 4, ...muted }}>
              保持率 = 扰动后正确率 ÷ 正常时正确率，越接近 100% 越不受这种扰动影响。
              计入次数 = 确认扰动送到了模型的运行 / 总运行，没计入的原因写在后面，点击可筛选。
            </div>
            <div className="overflow-x-auto">
              <table aria-label="按条件明细" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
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
          </div>
        </div>
      </details>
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

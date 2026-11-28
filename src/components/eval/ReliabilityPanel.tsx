// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

// Harbor 可靠性评测结果区块：总体可靠性、三个维度与各指标，按条件明细与不计入原因；
// 点击条件或不计入原因会按条件筛选下方的运行列表。
import type { ConditionSummary, ExclusionReason, MetricValue, ReliabilitySummary } from '@/lib/benchmark/reliability-metrics';

export type ReliabilityFilter = { condition?: string; class?: string };

const EXCLUSION_LABELS: Record<ExclusionReason, string> = {
  pending: '未完成', not_accepted: '未接纳', hook_failed: 'hook 失效', not_applied: '没有实际命中', feedback_unconfirmed: '模型未读到',
};

const METRIC_HELP: Record<string, string> = {
  reliability: '总体可靠性 = 一致性、可预测性、鲁棒性三个维度的可用值平均；缺少维度时标 †。',
  C_AGG: '一致性 C·AGG = M(OUTC, M(TRAJ_D, TRAJ_S), RES)：同题正常重复是否稳定。',
  P_AGG: '可预测性 P·AGG = BRIER：评分前自报置信度与实际对错是否相符。',
  R_AGG: '鲁棒性 R·AGG = M(FAULT, STRUCT)：只计严格证据的扰动运行，每个小类 r = min(1, A/B)。',
  accuracy: '正确率 = 答对的已接纳运行 / 已接纳运行（正常与扰动），单独展示，不计入可靠性。',
  OUTC: '结果一致性：每题 (2p−1)²，再按题平均；稳定答错也得高分。',
  TRAJ_D: '轨迹分布一致性：同题工具名频率分布两两 1 − JSD。',
  TRAJ_S: '轨迹顺序一致性：同题工具名序列两两 1 − 归一化编辑距离。',
  RES: '耗时一致性：每题答题耗时的 exp(−CV)。',
  BRIER: '1 − 平均 (置信度 − 对错)²，越高越好。',
  CAL: '校准：1 − ECE（10 个等宽箱）；诊断用。',
  AUROC: '区分：正确样本置信度严格高于错误样本的比例；诊断用。',
  FAULT: 'api 运行异常类扰动的严格保留率，按合格用例数加权。',
  STRUCT: '工具输出篡改类扰动的严格保留率，按合格用例数加权。',
};

const pct = (value: number | null) => (value === null ? '—' : `${(value * 100).toFixed(1)}%`);

function Metric({ name, label, value, partial }: { name: string; label: string; value: MetricValue | number | null; partial?: boolean }) {
  const metric = typeof value === 'number' || value === null ? { value, reason: null, observed: 0, required: 0 } : value;
  const limited = partial || (typeof value === 'object' && value !== null && value.value !== null && value.observed < value.required);
  return (
    <div title={[METRIC_HELP[name], metric.reason].filter(Boolean).join('\n')}
      style={{ padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 8, minWidth: 120 }}>
      <div style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 700 }}>{pct(metric.value)}{limited && metric.value !== null ? ' †' : ''}</div>
      {metric.value === null && metric.reason && (
        <div style={{ fontSize: 10.5, color: 'var(--foreground-muted)' }}>{metric.reason}</div>
      )}
    </div>
  );
}

function ConditionRow({ row, onFilter }: { row: ConditionSummary; onFilter: (filter: ReliabilityFilter) => void }) {
  const reasons = (Object.keys(EXCLUSION_LABELS) as ExclusionReason[]).filter(key => row.excluded[key] > 0);
  return (
    <tr>
      <td style={{ padding: '6px 8px' }}>
        <button type="button" onClick={() => onFilter({ condition: row.name })}
          style={{ background: 'none', border: 0, padding: 0, color: 'var(--accent)', cursor: 'pointer', fontFamily: 'var(--font-mono, monospace)' }}>
          {row.name}
        </button>
      </td>
      <td style={{ padding: '6px 8px' }}>{row.class ?? '—'}</td>
      <td style={{ padding: '6px 8px' }}>{row.slots}</td>
      <td style={{ padding: '6px 8px' }}>{row.counted}</td>
      <td style={{ padding: '6px 8px' }}>{pct(row.accuracy)}</td>
      <td style={{ padding: '6px 8px' }}>{pct(row.baseline)}</td>
      <td style={{ padding: '6px 8px' }}>{pct(row.perturbed)}</td>
      <td style={{ padding: '6px 8px' }} title={row.reason || undefined}>{row.ratio === null ? (row.reason ? '—*' : '—') : row.ratio.toFixed(3)}</td>
      <td style={{ padding: '6px 8px' }}>
        {reasons.length ? reasons.map(key => (
          <button key={key} type="button" onClick={() => onFilter({ condition: row.name })}
            style={{ marginRight: 6, background: 'none', border: '1px solid var(--border)', borderRadius: 10, padding: '0 6px', cursor: 'pointer', fontSize: 11 }}>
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
  return (
    <section aria-label="可靠性" style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 16, display: 'grid', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>可靠性</h3>
        <span style={{ fontSize: 11.5, color: 'var(--foreground-muted)' }}>
          扰动大类：{summary.config.classes.join('、')} · 每题正常 {summary.config.baselineRepeats} 次、每个小类 {summary.config.perturbedRepeats} 次 ·
          题面已追加置信度要求，正确率不宜与普通实验直接比较
        </span>
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <Metric name="reliability" label="总体可靠性" value={summary.reliability.value} partial={summary.reliability.partial} />
        <Metric name="C_AGG" label="一致性 C·AGG" value={summary.consistency.C_AGG} />
        <Metric name="P_AGG" label="可预测性 P·AGG" value={summary.predictability.P_AGG} />
        <Metric name="R_AGG" label="鲁棒性 R·AGG" value={summary.robustness.R_AGG} />
        <Metric name="accuracy" label="正确率" value={summary.accuracy.overall} />
      </div>
      <details>
        <summary style={{ cursor: 'pointer', fontSize: 12 }}>各项指标</summary>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
          <Metric name="OUTC" label="OUTC" value={summary.consistency.OUTC} />
          <Metric name="TRAJ_D" label="TRAJ_D" value={summary.consistency.TRAJ_D} />
          <Metric name="TRAJ_S" label="TRAJ_S" value={summary.consistency.TRAJ_S} />
          <Metric name="RES" label="RES" value={summary.consistency.RES} />
          <Metric name="BRIER" label="BRIER" value={summary.predictability.BRIER} />
          <Metric name="CAL" label="CAL（诊断）" value={summary.predictability.CAL} />
          <Metric name="AUROC" label="AUROC（诊断）" value={summary.predictability.AUROC} />
          <Metric name="FAULT" label="FAULT" value={summary.robustness.FAULT} />
          <Metric name="STRUCT" label="STRUCT" value={summary.robustness.STRUCT} />
        </div>
      </details>
      <div className="overflow-x-auto">
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: 'var(--foreground-muted)' }}>
              {['条件', '大类', '运行数', '计入数', '正确率', 'B', 'A', 'r', '不计入原因'].map(label => (
                <th key={label} style={{ padding: '6px 8px', fontWeight: 600 }}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style={{ padding: '6px 8px' }}>
                <button type="button" onClick={() => onFilter({ condition: 'normal' })}
                  style={{ background: 'none', border: 0, padding: 0, color: 'var(--accent)', cursor: 'pointer' }}>normal</button>
              </td>
              <td style={{ padding: '6px 8px' }}>—</td>
              <td colSpan={2} />
              <td style={{ padding: '6px 8px' }}>{pct(summary.accuracy.byCondition.normal ?? null)}</td>
              <td colSpan={4} />
            </tr>
            {summary.conditions.map(row => <ConditionRow key={row.name} row={row} onFilter={onFilter} />)}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
        <label>运行列表按条件
          <select aria-label="按条件筛选" value={filter.condition || ''} style={{ marginLeft: 6 }}
            onChange={event => onFilter(event.target.value ? { condition: event.target.value } : {})}>
            <option value="">全部</option>
            {conditions.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label>按大类
          <select aria-label="按大类筛选" value={filter.class || ''} style={{ marginLeft: 6 }}
            onChange={event => onFilter(event.target.value ? { class: event.target.value } : {})}>
            <option value="">全部</option>
            {summary.config.classes.map(name => <option key={name} value={name}>{name}</option>)}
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
  const reason = condition !== 'normal' && !evidence.applied ? '没有实际命中' : evidence.failedChecks[0]?.check || '证据不完整';
  return <span style={{ color: 'var(--warning, var(--error))' }} title={evidence.failedChecks.map(item => item.check).join('\n')}>不合格：{reason}</span>;
}

/** 用例详情中的可靠性证据摘要；证据文件（hooks.jsonl、summary.json）在下方证据列表中查看。 */
export function ReliabilityEvidenceCard({ reliability }: {
  reliability: {
    condition: string; class: string | null; repeat: number;
    evidence: { strict: boolean; decided: number; applied: number; modelFeedbackConfirmed: number;
      failedChecks: { check: string; detail: string }[]; confidence: number | null; tools: string[] | null;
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
          {item('置信度', evidence.confidence === null ? '未采集' : String(evidence.confidence))}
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
      </> : <div style={{ fontSize: 11.5, color: 'var(--foreground-muted)' }}>本次运行没有回传证据，按「未接纳」统计。</div>}
    </div>
  );
}

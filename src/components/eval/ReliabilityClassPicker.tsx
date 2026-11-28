// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

// 新建实验第一步「可靠性评测」下的扰动大类选择：默认全选，至少保留一类；
// 每类固定跑目录给出的默认小类，小类不可选。

export type ReliabilityCatalogView = {
  version: string;
  classes: { key: string; label: string; defaults: string[] }[];
  conditions: { name: string; class: string; summary: string }[];
  defaults: { baselineRepeats: number; perturbedRepeats: number };
};

/** 每道题的运行次数：正常重复 + 选中大类的默认小类 × 扰动重复。 */
export function reliabilitySlotsPerCase(catalog: ReliabilityCatalogView, selected: string[]) {
  const subtypes = catalog.classes.filter(item => selected.includes(item.key)).reduce((sum, item) => sum + item.defaults.length, 0);
  return catalog.defaults.baselineRepeats + subtypes * catalog.defaults.perturbedRepeats;
}

export function ReliabilityClassPicker({ catalog, error, selected, onChange, caseCount, agentSupported }: {
  catalog: ReliabilityCatalogView | null;
  error: string;
  selected: string[];
  onChange: (next: string[]) => void;
  caseCount: number;
  agentSupported: boolean;
}) {
  const box: React.CSSProperties = {
    marginTop: 12, padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--background-secondary)',
    display: 'grid', gap: 8, fontSize: 12,
  };
  if (error) return <div role="alert" style={{ ...box, color: 'var(--error)' }}>{error}</div>;
  if (!catalog) return <div role="status" style={box}>正在读取扰动类型…</div>;
  const summaries = new Map(catalog.conditions.map(item => [item.name, item.summary]));
  const perCase = reliabilitySlotsPerCase(catalog, selected);
  return (
    <div style={box} aria-label="扰动类型">
      <div style={{ fontWeight: 700 }}>扰动类型（至少选一类）</div>
      {catalog.classes.map((item) => {
        const checked = selected.includes(item.key);
        const last = checked && selected.length === 1;
        return (
          <label key={item.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: last ? 'not-allowed' : 'pointer' }}>
            <input
              type="checkbox"
              checked={checked}
              disabled={last}
              title={last ? '至少保留一类扰动' : undefined}
              onChange={() => onChange(checked
                ? selected.filter(key => key !== item.key)
                : catalog.classes.map(entry => entry.key).filter(key => key === item.key || selected.includes(key)))}
            />
            <span>
              <strong>{item.label} · {item.key}</strong>
              <span style={{ display: 'block', color: 'var(--foreground-muted)' }}>
                {item.defaults.map(name => `${name}（${summaries.get(name) || name}）`).join('、')}
              </span>
            </span>
          </label>
        );
      })}
      <div style={{ color: 'var(--foreground-secondary)', lineHeight: 1.6 }}>
        会计算全部可靠性指标：一致性、可预测性、鲁棒性和总体可靠性。
        每道题正常运行 {catalog.defaults.baselineRepeats} 次，每个扰动小类各 {catalog.defaults.perturbedRepeats} 次；
        题面末尾会追加置信度要求。
        {caseCount > 0 ? ` 已选 ${caseCount} 题 × ${perCase} = ${caseCount * perCase} 次运行。` : ` 每题 ${perCase} 次运行。`}
      </div>
      {!agentSupported && (
        <div role="alert" style={{ color: 'var(--warning, var(--error))' }}>可靠性评测当前只支持本机 OpenCode，请选择 OpenCode Agent。</div>
      )}
    </div>
  );
}

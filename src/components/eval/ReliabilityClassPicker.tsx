// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { reliabilityClassConditions } from '@/lib/benchmark/reliability-slots';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export type ReliabilityCatalogView = {
  version: string;
  classes: { key: string; label: string; defaults: string[] }[];
  conditions: { name: string; class: string }[];
  defaults: { baselineRepeats: number; perturbedRepeats: number };
};

const CLASS_COPY: Partial<Record<string, { label: string; description: string }>> = {
  FAULT: { label: '工具出错', description: '让工具超时、报错或返回空白，看 Agent 能不能继续完成任务。' },
  STRUCT: { label: '工具结果换格式', description: '给工具结果加行号或换一种排版，看 Agent 能不能读懂同样的内容。' },
};

const SUBTYPE_LABELS: Partial<Record<string, string>> = {
  authorization: '权限错误',
  'connection-reset': '连接中断',
  'empty-result': '返回空结果',
  'internal-error': '内部错误',
  'invalid-result': '返回无效结果',
  'json-field-case': '更改字段大小写',
  'json-nested': '增加数据嵌套',
  'json-order': '调整字段顺序',
  'json-space': '调整空格和缩进',
  'line-numbers': '添加行号',
  'page-frame': '添加网页外框',
  'service-error': '服务错误',
  'text-envelope': '给文本套一层格式',
  'tool-timeout': '工具超时',
  'truncated-result': '截短结果',
  unavailable: '服务不可用',
};

/** 返回向导中用于下拉选项和待运行清单的条件名称。 */
export function reliabilityConditionLabel(condition: string): string {
  if (condition === 'normal') return '正常对照';
  return SUBTYPE_LABELS[condition] ?? condition;
}

export function ReliabilityClassPicker({ catalog, error, selected, onChange, selectedSubtypes, onSubtypesChange }: {
  catalog: ReliabilityCatalogView | null;
  error: string;
  selected: string[];
  onChange: (next: string[]) => void;
  selectedSubtypes: Record<string, string[]>;
  onSubtypesChange: (key: string, next: string[]) => void;
}) {
  const box: React.CSSProperties = {
    marginTop: 12, padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: 'var(--background-secondary)',
    display: 'grid', gap: 8, fontSize: 12,
  };
  if (error) return <div role="alert" style={{ ...box, color: 'var(--error)' }}>{error}</div>;
  if (!catalog) return <div role="status" style={box}>正在读取扰动类型…</div>;

  return (
    <div style={box} aria-label="扰动类型">
      <div className="font-semibold">扰动类型（至少选一类）</div>
      {catalog.classes.map((item) => {
        const copy = CLASS_COPY[item.key];
        const label = copy?.label ?? item.label;
        const checked = selected.includes(item.key);
        const last = checked && selected.length === 1;
        const subtypes = selectedSubtypes[item.key] ?? item.defaults;
        const options = reliabilityClassConditions(catalog.conditions, item);
        return (
          <div key={item.key} className="flex flex-wrap items-start justify-between gap-2">
            <label className="flex flex-1 items-start gap-2" style={{ cursor: last ? 'not-allowed' : 'pointer' }}>
              <input
                type="checkbox"
                className="mt-0.5"
                checked={checked}
                disabled={last}
                title={last ? '至少保留一类扰动' : undefined}
                onChange={() => onChange(checked
                  ? selected.filter(key => key !== item.key)
                  : catalog.classes.map(entry => entry.key).filter(key => key === item.key || selected.includes(key)))}
              />
              <span>
                <strong>{label}</strong>
                {copy && <span className="block text-foreground-muted">{copy.description}</span>}
              </span>
            </label>
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm" disabled={!checked} aria-label={label + '小类'}>
                  {checked ? '小类 · 已选 ' + subtypes.length : '小类'} <ChevronDown aria-hidden="true" className="size-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" aria-label={label + '小类'} className="max-h-64 w-52 overflow-auto p-2 text-sm">
                {options.map((name) => {
                  const chosen = subtypes.includes(name);
                  const only = chosen && subtypes.length === 1;
                  return (
                    <label key={name} className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-background-secondary">
                      <input
                        type="checkbox"
                        checked={chosen}
                        disabled={only}
                        title={only ? '至少保留一个小类' : undefined}
                        onChange={() => onSubtypesChange(item.key, chosen ? subtypes.filter(value => value !== name) : [...subtypes, name])}
                      />
                      {reliabilityConditionLabel(name)}
                    </label>
                  );
                })}
              </PopoverContent>
            </Popover>
          </div>
        );
      })}
    </div>
  );
}

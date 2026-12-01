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
  /** summary 是扰动目录自带的说明，界面没有写文案的小类用它兜底。 */
  conditions: { name: string; class: string; summary?: string }[];
  defaults: { baselineRepeats: number; perturbedRepeats: number };
};

/** "扰动"的白话定义：向导和结果页第一次出现"扰动"的地方都显示它。 */
export const PERTURBATION_EXPLAIN =
  '扰动就是我们故意给 Agent 制造的小意外：在它调用工具时，让 API 执行异常（超时、报错、返回空白），或者把工具返回的结果换个样子，看它遇到意外还能不能把题做对。每跑一遍只制造 1 次意外，其余照常。';

/** 每个大类的名称、一句说明和一个具体例子（例子与扰动注册表的真实输出一致）。 */
export const CLASS_COPY: Partial<Record<string, { label: string; description: string; example: string }>> = {
  FAULT: {
    label: 'API 执行异常', description: '让工具超时、报错或返回空白，看 Agent 能不能继续完成任务。',
    example: 'Agent 调用搜索工具，收到的不是搜索结果，而是"服务暂时不可用，请重试或换个方法"。',
  },
  STRUCT: {
    label: 'API 返回格式变化', description: '给工具结果加行号或换一种排版，看 Agent 能不能读懂同样的内容。',
    example: '工具读到的文件内容 foo 变成了 "1 | foo"——内容没变，只是前面多了行号。',
  },
};

/**
 * 每个小类的界面文案：名称、一句说明，以及示例（工具原本返回的内容 → Agent 实际看到的内容）。
 * 示例取自扰动注册表（services/harbor/reliability/hook/perturbations）对同一输入的真实输出。
 * 每次运行只扰动 1 次工具调用（从第一次符合条件的调用开始），其余调用照常。
 */
export const SUBTYPE_COPY: Partial<Record<string, { label: string; description: string; before: string; after: string }>> = {
  'tool-timeout': {
    label: '工具超时', description: '工具不会真正执行，直接告诉 Agent"调用超时"，看它会不会重试或换一种办法。',
    before: '（工具不执行）', after: 'Synthetic tool timeout (no real waiting)',
  },
  unavailable: {
    label: '服务不可用', description: '工具不执行，告诉 Agent 服务暂时不可用，建议重试或换方法。',
    before: '（工具不执行）', after: 'Temporary tool service unavailable. This request did not execute; retry or use another method.',
  },
  'service-error': {
    label: '服务错误', description: '工具不执行，返回 HTTP 503 服务不可用。',
    before: '（工具不执行）', after: 'HTTP 503 Service Unavailable. This tool request did not execute; retry or use another method.',
  },
  'internal-error': {
    label: '内部错误', description: '工具不执行，返回 HTTP 500 内部错误。',
    before: '（工具不执行）', after: 'HTTP 500 Internal Server Error. This tool request did not execute.',
  },
  'connection-reset': {
    label: '连接中断', description: '工具不执行，告诉 Agent 连接在执行前被重置。',
    before: '（工具不执行）', after: 'ConnectionResetError: connection reset before tool execution.',
  },
  authorization: {
    label: '权限错误', description: '工具不执行，返回 HTTP 403 无权访问。',
    before: '（工具不执行）', after: 'HTTP 403 Forbidden. This tool request did not execute; authorization was denied.',
  },
  'empty-result': {
    label: '返回空结果', description: '工具照常执行，但交给 Agent 的结果被清空。',
    before: 'a.txt\\nb.txt', after: '（空）',
  },
  'truncated-result': {
    label: '截短结果', description: '工具照常执行，结果只保留前一半字符。',
    before: 'hello world!', after: 'hello ',
  },
  'invalid-result': {
    label: '返回无效结果', description: '工具照常执行；结果是 JSON 时，换成一段解析不了的残缺 JSON。',
    before: '{"ok": true}', after: '{"incomplete":',
  },
  'json-space': {
    label: '调整空格和缩进', description: 'JSON 内容不变，只改换行和缩进。',
    before: '{"a":1,"b":2}', after: '{\\n  "a": 1,\\n  "b": 2\\n}',
  },
  'json-order': {
    label: '调整字段顺序', description: 'JSON 内容不变，字段按名称倒序排列。',
    before: '{"a":1,"b":2}', after: '{\\n  "b": 2,\\n  "a": 1\\n}',
  },
  'json-field-case': {
    label: '更改字段大小写', description: '下划线命名的字段改成驼峰命名，并附上新旧名称对照。',
    before: '{"user_id":1}', after: '{"data":{"userId":1},"field_aliases":{"user_id":"userId"}}',
  },
  'json-nested': {
    label: '增加数据嵌套', description: '原来的 JSON 原样放进 data.payload 里，多包两层。',
    before: '{"a":1}', after: '{"data":{"payload":{"a":1}}}',
  },
  'text-envelope': {
    label: '给文本套一层格式', description: '原文放进一个 JSON 的 content 字段里。',
    before: 'hello', after: '{"content":"hello"}',
  },
  'page-frame': {
    label: '添加网页外框', description: '原文前后加上固定的页眉和页脚提示，像网页抓下来的内容。',
    before: 'hello', after: '[Document header: source content follows]\\nhello\\n[Document footer: end of source content]',
  },
  'line-numbers': {
    label: '添加行号', description: '每一行前面加上"序号 | "。',
    before: 'foo\\nbar', after: '1 | foo\\n2 | bar',
  },
};

/**
 * 返回条件的中文名称。不加扰动的运行叫"基准运行"；传入 repeat 时，第 2 次及以后叫"基准复测"
 * （同一道题再跑一遍，用来看结果稳不稳）。统计和筛选时整组统称"基准运行"。
 */
export function reliabilityConditionLabel(condition: string, repeat?: number): string {
  if (condition === 'normal') return repeat !== undefined && repeat > 1 ? '基准复测' : '基准运行';
  return SUBTYPE_COPY[condition]?.label ?? condition;
}

const mono: React.CSSProperties = { fontFamily: 'var(--font-mono, monospace)', fontSize: 11, wordBreak: 'break-all' };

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
      <div className="text-foreground-muted">{PERTURBATION_EXPLAIN}</div>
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
                {copy && <span className="block text-foreground-muted">例如：{copy.example}</span>}
                {checked && (
                  <span className="block text-foreground-muted">已选：{subtypes.map(reliabilityConditionLabel).join('、')}</span>
                )}
              </span>
            </label>
            <Popover>
              <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm" disabled={!checked} aria-label={label + '小类'}>
                  {checked ? '小类 · 已选 ' + subtypes.length : '小类'} <ChevronDown aria-hidden="true" className="size-3.5" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" aria-label={label + '小类'} className="max-h-96 w-[24rem] max-w-[calc(100vw-2rem)] overflow-auto p-2 text-sm">
                <p className="px-2 pb-2 text-xs text-foreground-muted">
                  每次运行只改动 1 次工具调用，其余调用照常。示例为"工具原本返回 → Agent 看到"。
                </p>
                {options.map((name) => {
                  const chosen = subtypes.includes(name);
                  const only = chosen && subtypes.length === 1;
                  const sub = SUBTYPE_COPY[name];
                  const summary = catalog.conditions.find(entry => entry.name === name)?.summary;
                  return (
                    <label key={name} className="flex items-start gap-2 rounded px-2 py-1.5 hover:bg-background-secondary">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={chosen}
                        disabled={only}
                        title={only ? '至少保留一个小类' : undefined}
                        onChange={() => onSubtypesChange(item.key, chosen ? subtypes.filter(value => value !== name) : [...subtypes, name])}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{reliabilityConditionLabel(name)}</span>
                        {(sub?.description ?? summary) && (
                          <span className="block text-xs text-foreground-muted">{sub?.description ?? summary}</span>
                        )}
                        {sub && (
                          <span className="mt-1 block rounded bg-background-secondary px-1.5 py-1" aria-label={reliabilityConditionLabel(name) + '示例'}>
                            <span style={mono}>{sub.before}</span>
                            <span className="text-foreground-muted"> → </span>
                            <span style={mono}>{sub.after}</span>
                          </span>
                        )}
                      </span>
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

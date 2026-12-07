// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
'use client';

import { useState } from 'react';
import { ChevronDown, CircleHelp } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { reliabilityClassConditions } from '@/lib/benchmark/reliability-slots';

export type ReliabilityCatalogView = {
  version: string;
  classes: { key: string; label: string; defaults: string[] }[];
  /** summary 是扰动目录自带的说明，界面没有写文案的小类用它兜底。 */
  conditions: { name: string; class: string; summary?: string }[];
  defaults: { baselineRepeats: number; perturbedRepeats: number };
};

/** 实验设计页中「扰动类型」的悬浮说明。 */
export const PERTURBATION_EXPLAIN =
  '扰动就是我们故意给 Agent 制造的小意外：在它调用工具时，让 API 执行异常（超时、报错、返回空白），或者把工具返回的结果换个样子，看它遇到意外还能不能把题做对。每跑一遍只制造 1 次意外，其余照常。';

/** 每个大类的名称、一句说明和一个具体例子（例子只在结果页鲁棒性详情中显示，与扰动注册表的真实输出一致）。 */
export const CLASS_COPY: Partial<Record<string, { label: string; description: string; example: string }>> = {
  FAULT: {
    label: 'API 执行异常', description: '让工具超时、报错或返回空白，看 Agent 能不能继续完成任务。',
    example: 'Agent 调用搜索工具，收到的不是搜索结果，而是"服务暂时不可用，请重试或换个方法"。',
  },
  STRUCT: {
    label: '工具结果异常', description: '给工具结果加行号或换一种排版，看 Agent 能不能读懂同样的内容。',
    example: '工具读到的文件内容 foo 变成了 "1 | foo"——内容没变，只是前面多了行号。',
  },
};

const NORMAL_TOOL_CALL_EXAMPLE = '调用成功，拿到结果。';

/**
 * 每个小类的界面文案：名称、一句说明，以及示例（扰动前的原始内容和扰动后的实际内容）。
 * 扰动后的示例取自扰动注册表，执行前报错的小类使用正常调用作为对照。
 * 每次运行只扰动 1 次工具调用（从第一次符合条件的调用开始），其余调用照常。
 */
export const SUBTYPE_COPY: Partial<Record<string, { label: string; description: string; before: string; after: string }>> = {
  'tool-timeout': {
    label: '工具超时', description: '工具不会真正执行，直接告诉 Agent"调用超时"，看它会不会重试或换一种办法。',
    before: NORMAL_TOOL_CALL_EXAMPLE, after: 'Synthetic tool timeout (no real waiting)',
  },
  unavailable: {
    label: '服务不可用', description: '工具不执行，告诉 Agent 服务暂时不可用，建议重试或换方法。',
    before: NORMAL_TOOL_CALL_EXAMPLE, after: 'Temporary tool service unavailable. This request did not execute; retry or use another method.',
  },
  'service-error': {
    label: '服务错误', description: '工具不执行，返回 HTTP 503 服务不可用。',
    before: NORMAL_TOOL_CALL_EXAMPLE, after: 'HTTP 503 Service Unavailable. This tool request did not execute; retry or use another method.',
  },
  'internal-error': {
    label: '内部错误', description: '工具不执行，返回 HTTP 500 内部错误。',
    before: NORMAL_TOOL_CALL_EXAMPLE, after: 'HTTP 500 Internal Server Error. This tool request did not execute.',
  },
  'connection-reset': {
    label: '连接中断', description: '工具不执行，告诉 Agent 连接在执行前被重置。',
    before: NORMAL_TOOL_CALL_EXAMPLE, after: 'ConnectionResetError: connection reset before tool execution.',
  },
  authorization: {
    label: '权限错误', description: '工具不执行，返回 HTTP 403 无权访问。',
    before: NORMAL_TOOL_CALL_EXAMPLE, after: 'HTTP 403 Forbidden. This tool request did not execute; authorization was denied.',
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

/** 注册表示例里的换行写作 \\n，展示时还原成真正的换行。 */
const shown = (text: string) => text.replace(/\\n/g, '\n');

/** 展示同一类操作在正常和施加扰动时的对照示例。 */
function Example({ name }: { name: string }) {
  const copy = SUBTYPE_COPY[name];
  if (!copy) return null;
  const text = 'block whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[11px] leading-snug line-clamp-3';
  const caption = 'block text-[10.5px] font-medium text-foreground-muted';
  return (
    <span className="mt-2 block" aria-label={reliabilityConditionLabel(name) + '示例'}>
      <span className="block rounded-md border border-border bg-background-secondary px-2.5 py-1.5"
        style={{ borderLeft: '2px solid var(--border-dark)' }}>
        <span className={caption}>扰动前</span>
        <span className={text} title={shown(copy.before)}>{shown(copy.before)}</span>
      </span>
      <span aria-hidden="true" className="block py-0.5 text-center text-[11px] leading-none text-foreground-muted">↓</span>
      <span className="block rounded-md border border-border px-2.5 py-1.5"
        style={{ borderLeft: '2px solid color-mix(in srgb, var(--warning) 45%, var(--border))', background: 'color-mix(in srgb, var(--warning) 5%, var(--background))' }}>
        <span className={caption}>扰动后</span>
        <span className={text} title={shown(copy.after)}>{shown(copy.after)}</span>
      </span>
    </span>
  );
}

export function ReliabilityClassPicker({ catalog, error, selected, onChange, selectedSubtypes, onSubtypesChange }: {
  catalog: ReliabilityCatalogView | null;
  error: string;
  selected: string[];
  onChange: (next: string[]) => void;
  selectedSubtypes: Record<string, string[]>;
  onSubtypesChange: (key: string, next: string[]) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const box = 'mt-3 grid gap-3 rounded-lg border border-border bg-background-secondary p-3 text-xs';
  if (error) return <div role="alert" className={box} style={{ color: 'var(--error)' }}>{error}</div>;
  if (!catalog) return <div role="status" className={box}>正在读取扰动类型…</div>;

  return (
    <div className={box} aria-label="扰动类型">
      <div className="flex items-center gap-1.5">
        <span className="text-sm font-semibold">扰动类型</span>
        <Tooltip delayDuration={200} disableHoverableContent>
          <TooltipTrigger asChild>
            <button type="button" aria-label="什么是扰动"
              className="inline-flex size-5 cursor-help items-center justify-center rounded-full text-foreground-muted hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              <CircleHelp className="size-4" aria-hidden />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" sideOffset={6} hideArrow
            className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal border border-border bg-card p-3 text-left text-xs leading-relaxed text-foreground text-wrap shadow-md">
            {PERTURBATION_EXPLAIN}
          </TooltipContent>
        </Tooltip>
      </div>
      {catalog.classes.map((item) => {
        const copy = CLASS_COPY[item.key];
        const label = copy?.label ?? item.label;
        const checked = selected.includes(item.key);
        const last = checked && selected.length === 1;
        const subtypes = selectedSubtypes[item.key] ?? item.defaults;
        const options = reliabilityClassConditions(catalog.conditions, item);
        const expanded = checked && open === item.key;
        return (
          <div key={item.key} className={`rounded-lg border bg-card transition-colors ${checked ? 'border-primary-border' : 'border-border'}`}>
            <div className="flex flex-wrap items-start gap-3 p-3">
              <label className="flex min-w-0 flex-1 items-start gap-2.5" style={{ cursor: last ? 'not-allowed' : 'pointer' }}>
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-[var(--primary)]"
                  checked={checked}
                  disabled={last}
                  title={last ? '至少保留一类扰动' : undefined}
                  onChange={() => onChange(checked
                    ? selected.filter(key => key !== item.key)
                    : catalog.classes.map(entry => entry.key).filter(key => key === item.key || selected.includes(key)))}
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{label}</span>
                  {copy && <span className="mt-0.5 block text-foreground-muted">{copy.description}</span>}
                </span>
              </label>
              <button type="button" disabled={!checked} aria-label={label + '小类'} aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : item.key)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs hover:bg-background-secondary disabled:cursor-not-allowed disabled:opacity-50">
                {checked ? `小类 · 已选 ${subtypes.length}/${options.length}` : '小类'}
                <ChevronDown aria-hidden="true" className={`size-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />
              </button>
              {checked && !expanded && (
                <div className="flex w-full flex-wrap gap-1.5 pl-[26px]">
                  {subtypes.map(name => (
                    <span key={name} className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-foreground-secondary">
                      {reliabilityConditionLabel(name)}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {expanded && (
              <div className="border-t border-border p-3" aria-label={label + '小类列表'}>
                <p className="mb-2 text-foreground-muted">每跑一遍只改动 1 次工具调用，其余照常。至少保留一个小类。</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {options.map((name) => {
                    const chosen = subtypes.includes(name);
                    const only = chosen && subtypes.length === 1;
                    const sub = SUBTYPE_COPY[name];
                    const summary = catalog.conditions.find(entry => entry.name === name)?.summary;
                    return (
                      <label key={name}
                        className={`flex items-start gap-2 rounded-md border p-2.5 transition-colors ${chosen ? 'border-primary-border bg-primary-subtle' : 'border-border bg-background hover:bg-background-secondary'}`}
                        style={{ cursor: only ? 'not-allowed' : 'pointer' }}>
                        <input
                          type="checkbox"
                          className="mt-0.5 size-3.5 accent-[var(--primary)]"
                          checked={chosen}
                          disabled={only}
                          title={only ? '至少保留一个小类' : undefined}
                          onChange={() => onSubtypesChange(item.key, chosen ? subtypes.filter(value => value !== name) : [...subtypes, name])}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] font-medium">{reliabilityConditionLabel(name)}</span>
                          {(sub?.description ?? summary) && (
                            <span className="mt-0.5 block leading-relaxed text-foreground-muted">{sub?.description ?? summary}</span>
                          )}
                          <Example name={name} />
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

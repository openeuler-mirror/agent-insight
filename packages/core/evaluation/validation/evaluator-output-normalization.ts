/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { evaluatorOutputLimits, type Evidence, type EvalPoint, type EvalPointStatus, type EvaluatorOutput, type EvalVerdict } from '../interfaces/evaluator-output';
import type { NormalizeEvaluatorOutput } from '../interfaces/evaluator-output-normalization';

/**
 * 宽容归一化：接收评估器（尤其 LLM 文本解析后）的松散产物，收敛为合法契约。
 * - score 越界 → clamp 到 [0,100]；非数值 → 丢弃（等价"无分"）
 * - 0-1 量纲自动放大：score ∈ (0,1] 时按 ×100 处理（兼容旧评估器 0.0~1.0 约定）
 * - verdict 容忍中英文同义词；识别不了 → 丢弃（呈现层按 score 派生）
 * - summary 压平换行并截断到 200 字
 * - 非法评分点逐条丢弃而非整体失败
 */
export const normalizeEvaluatorOutput: NormalizeEvaluatorOutput = raw => {
  const out: EvaluatorOutput = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;

  const verdict = coerceVerdict(r.verdict);
  if (verdict) out.verdict = verdict;

  const summary = coerceSummary(r.summary);
  if (summary) out.summary = summary;

  const score = coerceScore(r.score);
  if (score !== undefined) out.score = score;

  if (Array.isArray(r.points)) {
    const pts: EvalPoint[] = [];
    for (const p of r.points.slice(0, evaluatorOutputLimits.points)) {
      const pt = coercePoint(p);
      if (pt) pts.push(pt);
    }
    if (pts.length) out.points = pts;
  }

  const ev = coerceEvidence(r.evidence);
  if (ev) out.evidence = ev;
  return out;
};

/** 宽容解析单个评分点（不含 children）；非法（无 label）返回 null。 */
function coercePoint(p: unknown): EvalPoint | null {
  if (!p || typeof p !== 'object') return null;
  const pr = p as Record<string, unknown>;
  const label = typeof pr.label === 'string' ? pr.label.trim().slice(0, evaluatorOutputLimits.label) : '';
  if (!label) return null;
  const pt: EvalPoint = { label };
  const ps = coerceScore(pr.score);
  if (ps !== undefined) pt.score = ps;
  const ev = coerceEvidence(pr.evidence);
  if (ev) pt.evidence = ev;
  const st = coerceStatus(pr.status);
  if (st) pt.status = st;
  if (typeof pr.skillAttributable === 'boolean') pt.skillAttributable = pr.skillAttributable;
  if (typeof pr.suggestion === 'string' && pr.suggestion.trim()) pt.suggestion = pr.suggestion.trim();
  const anchors = coerceAnchors(pr.anchors);
  if (anchors) pt.anchors = anchors;
  return pt;
}

// verdict 归一化：容忍英文别名与中文说法；未识别 → undefined（呈现层按 score 派生）。
const VERDICT_ALIASES: Record<string, EvalVerdict> = {
  pass: 'pass', passed: 'pass', ok: 'pass', success: 'pass', met: 'pass',
  达成: 'pass', 通过: 'pass', 完成: 'pass',
  warn: 'warn', warning: 'warn', partial: 'warn', partially_met: 'warn',
  部分达成: 'warn', 部分完成: 'warn', 部分通过: 'warn',
  fail: 'fail', failed: 'fail', not_met: 'fail', miss: 'fail',
  未达成: 'fail', 未通过: 'fail', 未完成: 'fail', 失败: 'fail',
};

function coerceVerdict(v: unknown): EvalVerdict | undefined {
  if (typeof v !== 'string') return undefined;
  return VERDICT_ALIASES[v.trim().toLowerCase()];
}

/** summary 归一化：压平空白 + 截断。空串视为未提供。 */
function coerceSummary(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  return s.length > evaluatorOutputLimits.summary ? `${s.slice(0, evaluatorOutputLimits.summary - 1)}…` : s;
}

function coerceScore(v: unknown): number | undefined {
  let n: number | undefined;
  if (typeof v === 'number' && Number.isFinite(v)) n = v;
  else if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) n = Number(v);
  if (n === undefined) return undefined;
  // 兼容旧评估器 0.0~1.0 输出约定：完整量纲（含满分 1）放大到 0-100
  if (n > 0 && n <= 1) n = n * 100;
  return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
}

// 状态归一化：容忍原评估器的 coverage 词汇（covered/partial/missing/not_applicable）
// 与中文（已覆盖/部分覆盖/未覆盖），未识别或 not_applicable → 不设 status。
function coerceStatus(v: unknown): EvalPointStatus | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (s === 'covered' || s === '已覆盖') return 'covered';
  if (s === 'partial' || s === '部分覆盖') return 'partial';
  if (s === 'missing' || s === '未覆盖') return 'missing';
  return undefined;
}

function coerceAnchors(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.map((x) => (typeof x === 'string' ? x.trim() : String(x ?? '').trim()))
    .filter(Boolean).slice(0, evaluatorOutputLimits.anchors);
  return out.length ? out : undefined;
}

function coerceEvidence(v: unknown): Evidence | undefined {
  if (!v) return undefined;
  if (typeof v === 'string') return v.trim() ? { md: v } : undefined;
  if (typeof v === 'object') {
    const r = v as Record<string, unknown>;
    if (typeof r.md === 'string' && r.md.trim()) return { md: r.md };
    if ('json' in r && r.json !== undefined && r.json !== null) return { json: r.json };
    // 裸对象直接视为 json 证据
    return { json: v };
  }
  return undefined;
}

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

import type { DemoFindingSuggestion, DemoSuggestionResult } from './types';

interface RawFinding {
  id?: unknown;
  impact?: unknown;
  summary?: unknown;
  evidence?: unknown;
  correctionGuidance?: unknown;
}

function asFindings(value: unknown): RawFinding[] {
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  if (Array.isArray(record.findings)) return record.findings as RawFinding[];
  if (record.report && typeof record.report === 'object') {
    const nested = record.report as Record<string, unknown>;
    if (Array.isArray(nested.findings)) return nested.findings as RawFinding[];
  }
  return [];
}

/**
 * 只做归一化与排序，不改写诊断结论。风险类优先，其次消耗类，最后是其它有建议的发现。
 */
export function extractSuggestions(reportJson: string | null | undefined): DemoSuggestionResult {
  if (!reportJson) return { findings: [], reason: '诊断报告尚未生成' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(reportJson);
  } catch {
    return { findings: [], reason: '诊断报告无法解析' };
  }
  const findings = asFindings(parsed)
    .map((item, index): DemoFindingSuggestion & { rank: number } => ({
      id: String(item.id || `finding_${index + 1}`),
      impact: String(item.impact || 'unknown'),
      summary: String(item.summary || ''),
      evidence: String(item.evidence || ''),
      correctionGuidance: String(item.correctionGuidance || '').trim(),
      rank: 0,
    }))
    .filter(item => item.summary && item.correctionGuidance);
  if (!findings.length) return { findings: [], reason: '本次诊断没有产生可采纳的 Skill 建议' };

  for (const item of findings) {
    item.rank = item.impact === 'risk' ? 0 : item.impact === 'recovered_cost' ? 1 : 2;
  }
  findings.sort((a, b) => a.rank - b.rank);
  return {
    findings: findings.slice(0, 5).map(item => ({
      id: item.id,
      impact: item.impact,
      summary: item.summary,
      evidence: item.evidence,
      correctionGuidance: item.correctionGuidance,
    })),
  };
}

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

import type { Artifacts } from '@/lib/diagnosis/presentation';
import { publishedFindings } from '@/lib/diagnosis/presentation';
import { optimizationFindings } from '@/lib/diagnosis/optimization';
import type { DemoSuggestionResult } from './types';

export function extractSuggestions(artifacts: Artifacts | null | undefined): DemoSuggestionResult {
  if (!artifacts?.output) return { findings: [], reason: '诊断报告尚未生成' };
  const { findings, eligibility } = optimizationFindings(artifacts);
  const published = new Map(publishedFindings(artifacts.output).map(({ step, f }) => [`${step}:${f.fm_type}`, f]));
  const severity = { high: 0, medium: 1, low: 2 };
  const selected = findings.filter(item => eligibility[item.id] === null)
    .sort((a, b) => severity[a.severity] - severity[b.severity]).slice(0, 5);
  if (!selected.length) return { findings: [], reason: '本次诊断没有产生可采纳的 Skill 建议' };
  return { findings: selected.map(item => ({
    id: item.id,
    impact: published.get(item.id)?.impacts?.some(impact => impact.kind === 'risk') ? 'risk' : 'quality_degrading',
    summary: item.summary, evidence: item.evidence, correctionGuidance: item.correctionGuidance,
  })) };
}

export async function readDemoDiagnosis(user: string, executionId: string, runId?: string) {
  const { checkAccess, getRun, history, readArtifact, uuid } = await import('@/lib/diagnosis/runs');
  let run;
  if (runId) {
    if (!uuid.test(runId)) return null;
    try { run = getRun(user, runId); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  } else {
    run = history(user, executionId).find(item => !item.evaluation && !item.anchors.length && item.status === 'done' && item.ready.includes('output'));
  }
  if (!run || run.executionId !== executionId || run.evaluation || run.anchors.length || run.status !== 'done') return null;
  await checkAccess([run.executionId, run.rootId]);
  const [trajectory, output] = await Promise.all([
    readArtifact(user, run.runId, 'trajectory').then(JSON.parse),
    readArtifact(user, run.runId, 'output').then(JSON.parse),
  ]);
  return { run, artifacts: { trajectory, output } as Artifacts };
}

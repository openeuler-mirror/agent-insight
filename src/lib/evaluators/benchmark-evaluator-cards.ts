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

import type { BenchmarkPresentation } from '../../../packages/benchmark-protocol/src/contracts';
import type { PublicBenchmarkDatasetMeta } from '@/lib/benchmark/public-dataset';
import type { EvaluatorCard } from './custom-evaluator-model';

export interface BenchmarkEvaluatorCardSource {
  evaluatorKey: string;
  benchmarkName: string;
  presentation?: BenchmarkPresentation;
  datasetId?: string;
}

export function benchmarkEvaluatorDatasetLabel(name?: string | null): string {
  return name?.trim()
    .replace(/(?:^|\s*[·|–—-]\s*)Harbor(?:\s+Evaluator)?$|\s*[(（]\s*Harbor\s*[)）]$/i, '')
    .trim() || 'Benchmark';
}

export function benchmarkEvaluatorDisplayName(datasetName?: string | null): string {
  return `${benchmarkEvaluatorDatasetLabel(datasetName)} Evaluator`;
}

export function benchmarkEvaluatorCard(source: BenchmarkEvaluatorCardSource): EvaluatorCard {
  const evaluator = source.evaluatorKey === 'harbor' ? undefined : source.presentation?.evaluator;
  const datasetLabel = benchmarkEvaluatorDatasetLabel(source.benchmarkName);
  const primaryMetric = source.presentation?.result?.primaryMetric;

  return {
    id: source.datasetId
      ? `benchmark:${source.evaluatorKey}:${source.datasetId}`
      : `benchmark:${source.evaluatorKey}`,
    name: evaluator?.displayName || benchmarkEvaluatorDisplayName(source.benchmarkName),
    description: evaluator?.description || '按该题集的评分规则判定作答结果。',
    evaluatorType: 'Code',
    source: 'preset',
    category: 'res',
    targetTypes: ['Benchmark'],
    objectives: [primaryMetric?.label || 'Benchmark 评测'],
    scenarios: [datasetLabel],
    runMode: evaluator?.runMode || '按题评分',
    scoreRange: primaryMetric?.type === 'boolean' ? 'Pass / Fail' : 'Benchmark 指标',
    popularity: 100,
    mappedMetrics: [primaryMetric?.label || '结果'],
    status: 'ready',
    outputDescription: evaluator?.outputDescription,
    runtimeNote: `选择 ${datasetLabel} 数据集后自动绑定。隐藏评测材料由评分端使用。`,
  };
}

export function benchmarkDatasetEvaluatorCards(
  datasets: Array<{ id: string } & Partial<PublicBenchmarkDatasetMeta>>,
): EvaluatorCard[] {
  return datasets.flatMap(({ id, benchmark }) => {
    if (benchmark?.adapterKey !== 'harbor' || benchmark.status !== 'ready') return [];
    return [benchmarkEvaluatorCard({
      datasetId: id,
      evaluatorKey: benchmark.evaluatorKey,
      benchmarkName: benchmark.displayName,
      presentation: benchmark.presentation,
    })];
  });
}

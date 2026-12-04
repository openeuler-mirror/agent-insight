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

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('Benchmark uses the shared Agent list and checks execution after cases are selected', () => {
  const wizard = fs.readFileSync(path.join(process.cwd(), 'src/components/eval/ExperimentWizard.tsx'), 'utf8');
  assert.match(wizard, /agents\.filter\(agent => isBenchmarkDataset\s+\? agent\.targets\.some\(target => target\.reportedByClient\)/);
  assert.match(wizard, /new URLSearchParams\(\{ user \}\)/);
  assert.match(wizard, /await environment\.check\(\)/);
  assert.doesNotMatch(wizard, /preparableBenchmarkKeys|benchmarkUnavailableReasons/);
});

test('Agent and client labels hide the internal Harbor execution platform', () => {
  const wizard = fs.readFileSync(path.join(process.cwd(), 'src/components/eval/ExperimentWizard.tsx'), 'utf8');
  assert.match(wizard, /if \(isJiuwenEnterprise && agent\.label\) \{\s*return <option key=\{agent\.name\} value=\{agent\.name\}>\{agent\.label\}\{availabilityLabel\}<\/option>/);
  assert.match(wizard, /agentFrameworkLabel\(agent\.frameworks\)/);
  assert.match(wizard, /frameworks\.filter\(framework => framework !== 'harbor'\)/);
  assert.match(wizard, /\{frameworks && ` · \$\{frameworks\}`\}/);
  assert.match(wizard, /target\.platform === 'harbor' \? target\.host/);
  assert.doesNotMatch(wizard, /可通过 Harbor 调用|检查客户端的 Harbor 执行能力/);
});

test('Benchmark Trace generation follows public Manifest columns and search paths', () => {
  const wizard = fs.readFileSync(
    path.join(process.cwd(), 'src/components/eval/ExperimentWizard.tsx'),
    'utf8',
  );

  assert.match(wizard, />任务输入</);
  assert.match(wizard, /benchmarkPresentation\?\.caseTable\.columns/);
  assert.match(wizard, /benchmarkCaseColumns\.map/);
  assert.match(wizard, /benchmarkPresentation\?\.caseTable\.searchPaths/);
  assert.match(wizard, /benchmarkPresentationValue\(item, path\)/);
  assert.match(wizard, /aria-label=\{benchmarkPresentation\?\.caseTable\.searchPlaceholder/);
  assert.match(wizard, /replace\(\/\[\^a-z0-9\]\+\/g, ''\)/);
  assert.match(wizard, /filteredGenerationCases\.map/);
  assert.doesNotMatch(wizard, /已选 Case（/);
  assert.match(wizard, /setSelectedGenerated\(new Map\(\)\);\s+setBenchmarkInstanceSearch/);
  assert.match(wizard, /if \(chosenDataset\.datasetKind !== 'benchmark'\) \{\s+const generatedCases = generationCasesFromDataset\(chosenDataset\);\s+setSelectedGenerated/);
  assert.match(wizard, /数据集 Case<\/div>\s+\{!isBenchmarkDataset && <span style=\{\{ flex: 1 \}\} \/>\}/);
  assert.match(wizard, /\{isBenchmarkDataset \? '已选' : '已选择'\} \{selectedGenerated\.size\} \/ \{generationCases\.length\}/);
  assert.match(wizard, />\s*全选\s*<\/button>/);
  assert.match(wizard, /\{isBenchmarkDataset \? '清空选择' : '取消全选'\}/);
  assert.match(wizard, /aria-label=\{`选择 \$\{caseLabel\}`\}\s+checked=\{checked\}/);
  assert.match(wizard, /next\.delete\(item\.executionId\)/);
  assert.doesNotMatch(wizard, />操作<\/th>/);
  assert.match(wizard, /selectedDataset\.benchmark\.evaluatorKey/);
  assert.match(wizard, /benchmarkEvaluatorCard\(\{/);
  assert.doesNotMatch(wizard, /values\?\.instance_id/);
  assert.doesNotMatch(wizard, /benchmark:\$\{selectedDataset\.benchmark\.adapterKey\}/);
});

test('Benchmark result UI keeps generic submissions, points, and trend contracts', () => {
  const root = process.cwd();
  const detail = fs.readFileSync(path.join(root, 'src/components/eval/ExperimentDetail.tsx'), 'utf8');
  const caseDetail = fs.readFileSync(path.join(root, 'src/components/eval/ExperimentCaseDetail.tsx'), 'utf8');
  const artifacts = fs.readFileSync(path.join(root, 'src/components/eval/BenchmarkArtifactActions.tsx'), 'utf8');
  const trend = fs.readFileSync(path.join(root, 'src/lib/engine/experiment/baseline-trend.ts'), 'utf8');

  assert.match(detail, /benchmarkCaseColumns\.map/);
  assert.match(detail, /benchmarkMetricPresentation\?\.trueLabel/);
  assert.match(caseDetail, /评测结果<\/span>/);
  assert.match(caseDetail, /本题得分.*\/ 100/);
  assert.match(caseDetail, /无百分制得分/);
  assert.doesNotMatch(caseDetail, /原始指标|其他指标/);
  assert.match(caseDetail, /\['res', 'traj'\].*\.map/);
  assert.match(caseDetail, /!rows\.length && !isBenchmarkCase/);
  assert.match(caseDetail, /本次实验未选择轨迹评估器/);
  assert.doesNotMatch(caseDetail, /evidence\.passed|evidence\.total/);
  assert.match(artifacts, /下载评测证据（ZIP）/);
  assert.doesNotMatch(artifacts, /report\.json|test_output\.txt|run_instance\.log/);
  assert.match(trend, /aggregateLabel/);
  assert.doesNotMatch(trend, /adapterKey === 'swe-bench'/);
});

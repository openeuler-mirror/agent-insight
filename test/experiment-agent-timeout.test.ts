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

import {
  DEFAULT_EXPERIMENT_AGENT_TIMEOUT_SECONDS,
  MAX_BENCHMARK_RUN_TIMEOUT_SECONDS,
  MAX_EXPERIMENT_AGENT_TIMEOUT_SECONDS,
  MIN_EXPERIMENT_AGENT_TIMEOUT_SECONDS,
  isValidExperimentAgentTimeoutSeconds,
} from '../src/lib/engine/experiment/constants';

test('experiment wizard exposes and submits the Agent execution timeout', () => {
  const wizard = fs.readFileSync(
    path.join(process.cwd(), 'src/components/eval/ExperimentWizard.tsx'),
    'utf8',
  );
  const skillExperimentRoute = fs.readFileSync(
    path.join(process.cwd(), 'src/app/api/skill-workbench/skills/[name]/experiments/route.ts'),
    'utf8',
  );
  const skillExperimentService = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/skill-workbench/experiment-service.ts'),
    'utf8',
  );

  assert.equal(DEFAULT_EXPERIMENT_AGENT_TIMEOUT_SECONDS, 600);
  assert.equal(MIN_EXPERIMENT_AGENT_TIMEOUT_SECONDS, 30);
  assert.equal(MAX_EXPERIMENT_AGENT_TIMEOUT_SECONDS, 3_600);
  assert.equal(isValidExperimentAgentTimeoutSeconds(30), true);
  assert.equal(isValidExperimentAgentTimeoutSeconds(3_600), true);
  assert.equal(isValidExperimentAgentTimeoutSeconds(29), false);
  assert.equal(isValidExperimentAgentTimeoutSeconds(3_601), false);
  assert.equal(isValidExperimentAgentTimeoutSeconds(30.5), false);
  // Benchmark runs bound the whole Harbor trial; the limit is 2 hours for now.
  assert.equal(MAX_BENCHMARK_RUN_TIMEOUT_SECONDS, 7_200);
  assert.equal(isValidExperimentAgentTimeoutSeconds(6_120, MAX_BENCHMARK_RUN_TIMEOUT_SECONDS), true);
  assert.equal(isValidExperimentAgentTimeoutSeconds(7_201, MAX_BENCHMARK_RUN_TIMEOUT_SECONDS), false);
  assert.match(wizard, /Agent 单次执行上限（秒）/);
  assert.match(wizard, /单次运行上限（秒）/);
  assert.match(wizard, /min=\{MIN_EXPERIMENT_AGENT_TIMEOUT_SECONDS\}/);
  assert.match(wizard, /const max = benchmark \? MAX_BENCHMARK_RUN_TIMEOUT_SECONDS : MAX_EXPERIMENT_AGENT_TIMEOUT_SECONDS/);
  assert.match(wizard, /agentTimeoutSeconds,/);
  assert.match(wizard, /timeoutSeconds: agentTimeoutSeconds/);
  assert.match(wizard, /agentTimeoutRequired = skillPreset === 'skill-ab'/);
  assert.match(wizard, /Agent 单次执行上限[\s\S]*\$\{agentTimeoutSeconds\} 秒/);
  assert.match(skillExperimentRoute, /isValidExperimentAgentTimeoutSeconds\(agentTimeoutSeconds\)/);
  assert.match(skillExperimentRoute, /agentTimeoutSeconds,/);
  assert.match(skillExperimentService, /timeoutMs: agentTimeoutSeconds \* 1_000/);
  assert.doesNotMatch(skillExperimentService, /10 \* 60 \* 1000/);
});

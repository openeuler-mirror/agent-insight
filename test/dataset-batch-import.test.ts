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

/** 评测数据集批量导入 Tool/Skill 目录字段的契约测试。 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { parseBatchAuto, parseBatchFromFileContent, parseBatchJson } from '@/lib/dataset-batch-import';

test('导入 Tool/Skill 目录，并以顶层显式目录覆盖 values 中的旧值', () => {
  const result = parseBatchJson(JSON.stringify([
    {
      input: '分析日志',
      available_tools: [{ name: 'grep', description: '搜索文本' }],
      available_skills: [{ name: 'log-analysis', description: '分析日志模式' }],
    },
    {
      input: '无需工具',
      values: { scenario: 'boundary', available_tools: [{ name: 'stale' }] },
      available_tools: [],
    },
  ]), 'ideal_output');

  assert.deepEqual(result.cases.map((item) => item.values), [
    {
      available_tools: [{ name: 'grep', description: '搜索文本' }],
      available_skills: [{ name: 'log-analysis', description: '分析日志模式' }],
    },
    { scenario: 'boundary', available_tools: [] },
  ]);
});

const csvCases = [
  { name: '转义双引号', csv: 'input,expected_output\n"Say ""hello""",answer', input: 'Say "hello"', output: 'answer' },
  { name: '带逗号字段', csv: 'input,expected_output\n"a,b",answer', input: 'a,b', output: 'answer' },
  { name: 'LF 多行字段', csv: 'input,expected_output\n"line one\nline two",answer', input: 'line one\nline two', output: 'answer' },
  { name: 'CRLF 多行字段', csv: 'input,expected_output\r\n"line one\r\nline two",answer\r\n', input: 'line one\r\nline two', output: 'answer' },
  { name: '无表头及字段空白', csv: '  task  ,  result  ', input: 'task', output: 'result' },
  { name: '中文表头及 BOM', csv: '\uFEFF预期输出,输入\nresult,task', input: 'task', output: 'result' },
  { name: '闭合引号外空白', csv: 'input,expected_output\n  "task"  , "result" ', input: 'task', output: 'result' },
];

for (const entry of ['paste', 'file'] as const) {
  const parse = (text: string) => entry === 'paste'
    ? parseBatchAuto(text, 'ideal_output')
    : parseBatchFromFileContent(text, 'cases.csv', 'ideal_output');
  for (const example of csvCases) {
    test(`CSV ${entry} ${example.name}`, () => {
      const result = parse(example.csv);
      assert.equal(result.cases.length, 1, result.message);
      assert.equal(result.cases[0].input, example.input);
      assert.equal(result.cases[0].expectedOutput, example.output);
    });
  }
  for (const invalid of ['"unclosed,answer', '"task"extra,answer', 'ta"sk,answer']) {
    test(`CSV ${entry} 拒绝错误引号 ${invalid}`, () => {
      const result = parse(`input,expected_output\nvalid,answer\n${invalid}`);
      assert.equal(result.cases.length, 0);
      assert.match(result.message || '', /引号/);
    });
  }
}

test('CSV 保留带转义双引号和换行的 JSON 轨迹', () => {
  const trajectory = '{\n"steps": ["read_file"]\n}';
  const field = `"${trajectory.replace(/"/g, '""')}"`;
  for (const csv of [`input,expected_output,trajectory\ntask,result,${field}`, `task,result,${field}`]) {
    const result = parseBatchFromFileContent(csv, 'cases.csv', 'trajectory');
    assert.equal(result.cases.length, 1);
    assert.equal(result.cases[0].trajectory, trajectory);
  }
});

test('CSV 跳过物理空行并统计空数据项', () => {
  const result = parseBatchAuto('input,expected_output\n\n , \n"",\n"first\n\nlast",answer\n\n', 'ideal_output');
  assert.equal(result.skippedEmpty, 2);
  assert.equal(result.cases.length, 1);
  assert.equal(result.cases[0].input, 'first\n\nlast');
});

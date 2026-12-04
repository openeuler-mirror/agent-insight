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

import assert from 'node:assert/strict'
import test from 'node:test'
const { isEvidencePath, evidenceContentDisposition } = require('../packages/benchmark-protocol/artifact-path.cjs')
test('official evidence names support Unicode and spaces without accepting unsafe paths', () => {
  for (const name of ['评测结果.json', 'test results.json', '.report', 'a/report.json', 'b/report.json']) assert.equal(isEvidencePath(name), true, name)
  for (const name of ['', '../report', '/report', 'a//b', 'a/./b', 'a/../b', 'a\\b', 'a:b', 'a\n.json', 'name.', 'name ', 'a\u202eb', '\ud800.json']) assert.equal(isEvidencePath(name), false, name)
  assert.match(evidenceContentDisposition('评测/测试 结果.json'), /filename\*=UTF-8''%E6%B5%8B/)
  assert.equal(evidenceContentDisposition('report.json'), `attachment; filename="report.json"; filename*=UTF-8''report.json`)
})

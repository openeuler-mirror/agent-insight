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
import { test } from 'node:test';

import AdmZip from 'adm-zip';

import {
  parseDemoExampleDownloadKind,
  parseDemoSkillDownloadKind,
  readDemoExampleDownload,
} from '@/lib/demo/coding/downloads';

function zipEntries(buffer: Uint8Array): Map<string, string> {
  const zip = new AdmZip(Buffer.from(buffer));
  return new Map(zip.getEntries().map(entry => [entry.entryName, entry.getData().toString('utf8')]));
}

test('原始示例代码下载包含源码且不泄露参考修复', () => {
  const file = readDemoExampleDownload('initial');
  assert.equal(file.filename, 'coding-demo-original.zip');
  const entries = zipEntries(file.body);
  assert.ok(entries.has('coding-demo/src/money.js'));
  assert.ok(entries.has('coding-demo/README.md'));
  assert.ok([...entries.keys()].every(name => !name.includes('/fixtures/')));
  assert.ok([...entries.keys()].every(name => !name.endsWith('acceptance.result.json')));
});

test('优化后示例代码应用参考修复', () => {
  const initial = zipEntries(readDemoExampleDownload('initial').body);
  const fixed = zipEntries(readDemoExampleDownload('fixed').body);
  const reference = fs.readFileSync(
    path.join(process.cwd(), 'examples', 'coding-demo', 'fixtures', 'reference', 'src', 'money.js'),
    'utf8',
  );
  assert.notEqual(initial.get('coding-demo/src/money.js'), fixed.get('coding-demo/src/money.js'));
  assert.equal(fixed.get('coding-demo/src/money.js'), reference);
});

test('下载类型只接受已知取值', () => {
  assert.equal(parseDemoSkillDownloadKind('optimized'), 'optimized');
  assert.equal(parseDemoSkillDownloadKind('anything'), 'initial');
  assert.equal(parseDemoSkillDownloadKind(null), 'initial');
  assert.equal(parseDemoExampleDownloadKind('fixed'), 'fixed');
  assert.equal(parseDemoExampleDownloadKind(''), 'initial');
});

test('示例下载路由使用的文件名稳定', () => {
  assert.match(readDemoExampleDownload('fixed').filename, /^coding-demo-optimized\.zip$/);
});

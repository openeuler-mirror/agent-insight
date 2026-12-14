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
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import { BenchmarkArtifactContent } from '../src/components/eval/BenchmarkArtifactContent';
import { canPreviewBenchmarkArtifact, isMarkdownBenchmarkArtifact, resolveBenchmarkArtifactPreview } from '../src/lib/benchmark/presentation';
import { BenchmarkArtifactActions } from '../src/components/eval/BenchmarkArtifactActions';

test('Benchmark evidence renders one ZIP action and hides the submission and evidence file list', () => {
  const artifact = (name: string, kind: string) => ({ name, kind, mediaType: 'application/octet-stream', sizeBytes: 1, contentUrl: '/artifact' });
  const html = renderToStaticMarkup(createElement(BenchmarkArtifactActions, {
    user: 'synthetic',
    experimentId: 'experiment',
    completed: true,
    submissions: [artifact('answer.zip', 'submission')],
    evidence: [artifact('verifier/report.json', 'verifier'), artifact('verifier/reward.txt', 'verifier')],
  }));
  assert.equal((html.match(/<button/g) || []).length, 1);
  assert.match(html, /下载评测证据（ZIP）/);
  assert.doesNotMatch(html, /answer\.zip|report\.json|reward\.txt|运行记录|<details/);
});

test('standalone scoring evidence remains downloadable, and unrelated artifacts hide the action', () => {
  const artifact = (name: string, kind: string, evidenceSource?: string) => ({
    name, kind, evidenceSource, mediaType: 'text/plain', sizeBytes: 0, contentUrl: '/artifact',
  });
  const props = {
    user: 'synthetic',
    experimentId: 'experiment',
    completed: false,
    submissions: [artifact('answer.zip', 'submission')],
  };
  const standalone = renderToStaticMarkup(createElement(BenchmarkArtifactActions, {
    ...props, evidence: [artifact('test-stdout.txt', 'verifier')],
  }));
  assert.match(standalone, /下载评测证据（ZIP）/);
  const unrelated = renderToStaticMarkup(createElement(BenchmarkArtifactActions, {
    ...props, evidence: [artifact('stderr.log', 'test-output', 'platform'), artifact('run.log', 'harness-log')],
  }));
  assert.equal(unrelated, '');
});

test('Markdown evidence is recognized by MIME or original filename, without guessing from other text', () => {
  for (const artifact of [
    { name: 'report.bin', mediaType: 'text/markdown; charset=utf-8' },
    { name: '原始目录/报告.MD', mediaType: 'text/plain' },
    { name: 'report.markdown', mediaType: 'application/octet-stream' },
  ]) {
    assert.equal(isMarkdownBenchmarkArtifact(artifact), true);
    assert.equal(canPreviewBenchmarkArtifact(artifact), true);
  }
  assert.equal(isMarkdownBenchmarkArtifact({ name: 'report.json', mediaType: 'application/json' }), false);
  assert.equal(isMarkdownBenchmarkArtifact({ name: 'report.md.log', mediaType: 'text/plain' }), false);
});

test('Markdown preview renders report structure while original view retains source text', () => {
  const content = '# 官方报告\n\n| 指标 | 结果 |\n| --- | --- |\n| 正确 | 是 |\n\n- 原始条目\n\n```python\nprint("原文")\n```\n';
  const preview = renderToStaticMarkup(createElement(BenchmarkArtifactContent, { content, renderer: 'markdown' }));
  assert.match(preview, /<h1>官方报告<\/h1>/);
  assert.match(preview, /<table>/);
  assert.match(preview, /<li>原始条目<\/li>/);
  assert.match(preview, /<code class="language-python">/);
  const raw = renderToStaticMarkup(createElement(BenchmarkArtifactContent, { content, renderer: 'text' }));
  assert.match(raw, /# 官方报告/);
  assert.match(raw, /\| 指标 \| 结果 \|/);
  assert.match(raw, /```python/);
  assert.equal(raw.includes('<h1>'), false);
});

test('Markdown preview does not activate embedded HTML or unsafe link protocols', () => {
  const content = '<script>alert(1)</script>\n\n<iframe src="https://example.com"></iframe>\n\n[unsafe](javascript:alert%281%29)\n\n[safe](https://example.com/report)';
  const html = renderToStaticMarkup(createElement(BenchmarkArtifactContent, { content, renderer: 'markdown' }));
  assert.doesNotMatch(html, /<script|<iframe|href="javascript:/);
  assert.match(html, /href="https:\/\/example.com\/report"/);
});

test('HTML, CSV and JSONL use shared format detection', () => {
  const files = [
    { name: 'report.HTML', mediaType: 'application/octet-stream', format: 'html', renderer: 'html' },
    { name: 'scores.dat', mediaType: 'TEXT/CSV; charset=utf-8', format: 'csv', renderer: 'csv' },
    { name: 'events.log', mediaType: 'application/x-ndjson', format: 'jsonl', renderer: 'text' },
    { name: 'trace.JSONL', mediaType: 'application/octet-stream', format: 'jsonl', renderer: 'text' },
  ];
  for (const { name, mediaType, format, renderer } of files) {
    assert.deepEqual(resolveBenchmarkArtifactPreview({ name, mediaType }), { format, renderer, load: 'text' });
  }
});

test('HTML allows inline scripts only inside the sandboxed frame', () => {
  const content = '<h1>报告</h1><script>window.parent.alert("unsafe")</script>';
  const html = renderToStaticMarkup(createElement(BenchmarkArtifactContent, { content, filename: 'report.html', renderer: 'html' }));
  assert.match(html, /<iframe[^>]*sandbox="allow-scripts"/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /default-src &#x27;none&#x27;/);
  assert.match(html, /script-src &#x27;unsafe-inline&#x27;;/);
  assert.match(html, /&lt;h1&gt;报告&lt;\/h1&gt;/);
  assert.doesNotMatch(html, /<script/);
});

test('CSV preview keeps commas, escaped quotes and line breaks inside cells', () => {
  const content = '\uFEFFtask,details\r\n"case,1","line 1\nline ""2"""\r\n';
  const html = renderToStaticMarkup(createElement(BenchmarkArtifactContent, { content, renderer: 'csv' }));
  assert.match(html, /<th[^>]*>task<\/th>/);
  assert.match(html, /<td[^>]*>case,1<\/td>/);
  assert.match(html, /<td[^>]*>line 1\nline &quot;2&quot;<\/td>/);
});

test('JSONL uses the raw text view and preserves numeric values and malformed lines', () => {
  const content = '{"id":9007199254740993}\r\n\r\ninvalid JSON';
  const { renderer } = resolveBenchmarkArtifactPreview({ name: 'records.jsonl', mediaType: 'application/x-ndjson' });
  assert.equal(renderer, 'text');
  const html = renderToStaticMarkup(createElement(BenchmarkArtifactContent, { content, renderer }));
  assert.equal((html.match(/<pre/g) || []).length, 1);
  assert.doesNotMatch(html, /<details/);
  assert.match(html, /9007199254740993/);
  assert.match(html, /invalid JSON/);
});

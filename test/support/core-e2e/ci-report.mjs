import assert from 'node:assert/strict';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gradingCases, gradingErrors, gradingEvidence, requiredStages } from './ci-failure-summary.mjs';

export const titles = {
  build: '生产编译', ut: 'UT', '001': '001 准备与配置', '002': '002 上报与观测',
  '003': '003 Skill 与数据集', '004': '004 Trace 评测', '005': '005 故障检测恢复',
};
export const phases = Object.keys(titles);
// The collector and trusted publisher pin the PR workflow's mode independently of the submitted proof.
export const prGradingMode = 'process';
export const labels = { PASS: '通过', FAIL: '失败', BLOCKED: '阻塞', NOT_RUN: '未执行', INCOMPLETE: '不完整', CANCELED: '已取消' };
const countKeys = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const errors = new Set([...gradingErrors, 'MISSING_PREREQUISITE', 'CASE_INCOMPLETE', 'EXPECTED_STATE_TIMEOUT', 'STORAGE_MIGRATION_FAILED',
  'SERVICE_START_FAILED', 'SCENARIO_CHECK_FAILED', 'CASE_SETUP_FAILED', 'SUITE_SETUP_FAILED', 'DEPENDENCIES',
  'WEB_BUILD', 'WEB_ARCHIVE', 'UNIT_TESTS', 'TEST_PROCESS', 'JOB_FAILURE', 'REPORT_INVALID', 'BUILD_MISMATCH']);

function counts(raw) {
  if (!raw || !countKeys.every(key => nonnegative(raw[key]))) return;
  if (raw.tests !== raw.pass + raw.fail + raw.cancelled + raw.skipped + raw.todo) return;
  return Object.fromEntries(countKeys.map(key => [key, raw[key]]));
}

export function tapCounts(text) {
  const entries = [...text.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)];
  if (entries.length !== countKeys.length || !/^# duration_ms [\d.]+$/m.test(text)) return;
  return counts(Object.fromEntries(entries.map(([, key, value]) => [key, Number(value)])));
}

export function pythonCounts(text) {
  const summary = text.trimEnd().match(/Ran (\d+) tests? in [\d.]+s\s+(?:OK|FAILED)(?: \(([^)]+)\))?$/);
  if (!summary) return;
  const extras = Object.fromEntries([...(summary[2] ?? '').matchAll(/([\w ]+)=(\d+)/g)].map(([, key, n]) => [key.trim(), +n]));
  const tests = +summary[1];
  const skipped = (extras.skipped ?? 0) + (extras['expected failures'] ?? 0);
  const fail = (extras.errors ?? 0) + (extras.failures ?? 0) + (extras['unexpected successes'] ?? 0);
  return counts({ tests, pass: tests - skipped - fail, fail, skipped, cancelled: 0, todo: 0 });
}

function passed(row) {
  if (row.id === 'build') return !!row.buildId && !!row.digest;
  if (row.id === 'ut') return row.contracts && [row.node, row.harbor].every(c => c?.pass > 0 && !c.fail && !c.cancelled);
  if (gradingCases.has(row.id) && !row.grading) return false;
  const required = requiredStages[row.id];
  return !!row.digest && row.stages.length === required.length &&
    required.every((name, i) => row.stages[i].name === name && row.stages[i].status === 'PASS');
}

// The collector and the trusted commenter both rebuild a public projection.
// Never interpolate PR-supplied Markdown, error messages or fixture details.
export function project(id, raw, expectedMode) {
  assert.ok(Object.hasOwn(titles, id) && raw?.id === id && typeof raw.status === 'string' && Object.hasOwn(labels, raw.status));
  const row = { id, status: raw.status };
  if (nonnegative(raw.elapsedMs)) row.elapsedMs = raw.elapsedMs;
  if (errors.has(raw.errorCategory)) row.errorCategory = raw.errorCategory;
  if (digest(raw.digest)) row.digest = raw.digest;
  if (id === 'build') {
    if (typeof raw.buildId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.buildId)) row.buildId = raw.buildId;
  } else if (id === 'ut') {
    row.contracts = raw.contracts === true;
    row.node = counts(raw.node);
    row.harbor = counts(raw.harbor);
  } else {
    if (gradingCases.has(id)) row.grading = gradingEvidence(raw.grading, expectedMode);
    row.stages = (raw.stages ?? []).map(({ name, status, elapsedMs }) => {
      assert.ok(requiredStages[id].includes(name) && ['PASS', 'FAIL', 'RUNNING', 'BLOCKED'].includes(status));
      return { name, status, elapsedMs: nonnegative(elapsedMs) ? elapsedMs : undefined };
    });
  }
  if (row.status === 'PASS' && (row.errorCategory || !nonnegative(row.elapsedMs) || !passed(row))) {
    row.status = 'INCOMPLETE';
    row.errorCategory = 'REPORT_INVALID';
  }
  return row;
}

export function aggregate(context, reports, results, expectedMode = prGradingMode) {
  const rows = [];
  for (const id of phases) {
    let row;
    try {
      const report = reports[id];
      for (const key of ['revision', 'runId', 'attempt']) assert.equal(report[key], context[key]);
      assert.equal(report.phase, id);
      assert.equal(report.status, report.row.status);
      row = project(id, report.row, expectedMode);
      if (row.status === 'PASS' && requiredStages[id] && row.digest !== rows[0].digest) {
        row.status = 'INCOMPLETE';
        row.errorCategory = 'BUILD_MISMATCH';
      }
    } catch {
      row = { id, status: 'INCOMPLETE', errorCategory: 'REPORT_INVALID' };
    }
    if (results[id] === 'skipped') row = { id, status: 'NOT_RUN' };
    else if (results[id] === 'cancelled' || results[id] === 'canceled') row = { id, status: 'CANCELED' };
    else if (results[id] !== 'success' && !['BLOCKED', 'FAIL'].includes(row.status)) {
      row.status = 'FAIL';
      row.errorCategory = 'JOB_FAILURE';
    }
    rows.push(row);
  }
  return { ...context, phase: 'collect', status: rows.every(row => row.status === 'PASS') ? 'PASS' : 'FAIL', rows };
}

function table(rows) {
  return rows.map(row => {
    const elapsed = nonnegative(row.elapsedMs) ? (row.elapsedMs / 1000).toFixed(1) + ' 秒' : '—';
    const issue = row.stages?.find(stage => stage.status !== 'PASS')?.name;
    const notes = [row.buildId, row.errorCategory, issue,
      row.grading?.mode === 'process' && 'Harbor 进程评分自检 100 分，Trial 已回读',
      row.grading?.mode === 'docker' && 'Harbor Docker 评分自检 100 分，Trial 已回读'].filter(Boolean).join(' · ');
    return [titles[row.id], labels[row.status], elapsed, notes || '—'];
  });
}

const columns = ['阶段', '结果', '耗时', '说明'];
function notes(rows, details) {
  const lines = [];
  const ut = rows.find(row => row.id === 'ut');
  if (ut) {
    for (const [title, c] of [['Node UT', ut.node], ['Harbor Python', ut.harbor]]) {
      lines.push('', title + (c ? ' 共 ' + c.tests + ' 项，通过 ' + c.pass + '，失败 ' + c.fail + '，跳过 ' + c.skipped +
        '，取消 ' + c.cancelled + '，待办 ' + c.todo + '。' : ' 缺少完整计数。'));
    }
    lines.push('', '流水线契约检查' + (ut.contracts ? '通过。' : '未通过或未执行。'));
  }
  if (details) for (const row of rows) {
    if (!row.stages?.length) continue;
    lines.push('', '### ' + titles[row.id], '');
    for (const stage of row.stages) lines.push('- ' + stage.name + ' · ' + (labels[stage.status] ?? '中断') +
      (stage.elapsedMs != null ? ' · ' + stage.elapsedMs + ' ms' : ''));
  }
  lines.push('', '未执行、阻塞和不完整均不计为通过。E2E 使用本地模型协议模拟，不验证在线模型质量。');
  return lines.join('\n') + '\n';
}

export function markdown(rows, details = false) {
  const lines = [columns, columns.map(() => '---'), ...table(rows)];
  return lines.map(cells => '| ' + cells.join(' | ') + ' |').join('\n') + '\n' + notes(rows, details);
}

function htmlReport(heading, revision, rows) {
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const tr = (values, tag) => '<tr>' + values.map(v => '<' + tag + '>' + escape(v) + '</' + tag + '>').join('') + '</tr>';
  const detail = notes(rows, true).split('\n').filter(Boolean).map(line => line.startsWith('### ')
    ? '<h2>' + escape(line.slice(4)) + '</h2>' : '<p>' + escape(line) + '</p>').join('\n');
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${escape(heading)}</title>
<style>body{font:16px/1.5 system-ui;margin:32px auto;max-width:960px;padding:0 16px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;border:1px solid #d0d7de;padding:8px}
th{background:#f6f8fa}h2{font-size:18px;margin-top:24px}p{margin:6px 0}</style>
<h1>${escape(heading)}</h1><p>${escape(revision)}</p><table>${tr(columns, 'th')}
${table(rows).map(cells => tr(cells, 'td')).join('\n')}</table>${detail}</html>`;
}

export async function publishReport(directory, report) {
  const rows = report.rows ?? [report.row];
  const heading = (titles[report.phase] ?? '汇总与门禁') + ' · ' + labels[report.status];
  const revision = '测试提交 ' + report.revision + ' · 运行 ' + report.runId + ' · 第 ' + report.attempt + ' 次执行';
  const text = '## ' + heading + '\n\n' + revision + '\n\n' + markdown(rows, true);
  const html = htmlReport(heading, revision, rows);
  await mkdir(directory, { recursive: true });
  for (const [file, data] of [['report.json', JSON.stringify(report, null, 2)], ['summary.md', text], ['report.html', html]]) {
    await writeFile(join(directory, file), data);
  }
  if (process.env.ATOMGIT_STEP_SUMMARY) await appendFile(process.env.ATOMGIT_STEP_SUMMARY, text);
  console.log(text);
}

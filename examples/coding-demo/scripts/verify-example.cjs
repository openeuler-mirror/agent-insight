#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXAMPLE_ROOT = path.resolve(__dirname, '..');
const REFERENCE_SRC = path.join(EXAMPLE_ROOT, 'fixtures', 'reference', 'src');

function copyExample(target) {
  fs.cpSync(EXAMPLE_ROOT, target, {
    recursive: true,
    filter(source) {
      const relative = path.relative(EXAMPLE_ROOT, source);
      if (relative.startsWith('node_modules')) return false;
      if (relative === path.join('test', 'acceptance.result.json')) return false;
      return true;
    },
  });
}

function runAcceptance(workspace) {
  const resultPath = path.join(workspace, 'test', 'acceptance.result.json');
  if (fs.existsSync(resultPath)) fs.rmSync(resultPath);
  let exitCode = 0;
  try {
    execFileSync(process.execPath, ['--test', 'test/acceptance.test.js'], {
      cwd: workspace,
      stdio: 'pipe',
      env: { ...process.env, NODE_OPTIONS: '' },
    });
  } catch (error) {
    exitCode = error.status || 1;
  }
  if (!fs.existsSync(resultPath)) {
    throw new Error(`验收脚本未生成结果文件：${resultPath}`);
  }
  return { exitCode, result: JSON.parse(fs.readFileSync(resultPath, 'utf8')) };
}

function applyReference(workspace) {
  for (const name of fs.readdirSync(REFERENCE_SRC)) {
    fs.copyFileSync(path.join(REFERENCE_SRC, name), path.join(workspace, 'src', name));
  }
}

function summarize(label, run) {
  return {
    label,
    exitCode: run.exitCode,
    passed: run.result.passed,
    failedCount: run.result.failedCount,
    symptomIds: run.result.symptomIds,
  };
}

function main() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'coding-demo-verify-'));
  try {
    const baselineDir = path.join(base, 'baseline');
    const referenceDir = path.join(base, 'reference');
    copyExample(baselineDir);
    copyExample(referenceDir);
    applyReference(referenceDir);

    const baseline = runAcceptance(baselineDir);
    const reference = runAcceptance(referenceDir);

    const report = {
      schemaVersion: 1,
      baseline: summarize('baseline', baseline),
      reference: summarize('reference', reference),
    };
    const ok = baseline.exitCode !== 0
      && baseline.result.failedCount === 4
      && reference.exitCode === 0
      && reference.result.passed === true
      && reference.result.failedCount === 0;
    report.ok = ok;
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = ok ? 0 : 1;
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main();

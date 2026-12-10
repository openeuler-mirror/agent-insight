#!/usr/bin/env node
'use strict';
const C = require('./_common'),
  R = require('./fault_mode_registry'),
  S = require('./signal_engine');
function run_check(dir, only = null, all_warnings = false) {
  const [errs, warns] = R.lint(dir, only),
    reg = S.load_signals();
  if (reg.errors.length)
    console.log(
      `信号注册表：${reg.ordered().length} 个信号可读，${reg.errors.length} 处错误（见下）；词表不完整，模式里的 signals 只能按已加载的信号核对。`
    );
  else
    console.log(
      `信号注册表：${reg.ordered().length} 个信号（${reg.routable_ids().length} 个可路由），来自 scripts/signals/*.js。`
    );
  const scope = C.truth(only)
      ? `指定 ${only.length} 个文件（以 ${dir} 为上下文）`
      : `${Object.keys(R.load_patterns(dir)).length} 个模式`,
    one_sided = warns.filter((w) => w.includes('单边引用')),
    other = warns.filter((w) => !w.includes('单边引用'));
  if (errs.length) {
    console.error(`校验未通过（${scope}，${errs.length} 个问题）：`);
    for (const e of errs) console.error('  ✗ ' + e);
  } else console.log(`校验通过（${scope}）：结构完整，引用的信号都已注册。`);
  for (const w of other) console.error('  ⚠ ' + w);
  if (one_sided.length) {
    if (all_warnings) for (const w of one_sided) console.error('  ⚠ ' + w);
    else
      console.error(
        `  ⚠ 分界单边引用 ${one_sided.length} 对（A 列了 B、B 没回指 A）——不影响使用；逐条看加 --all-warnings`
      );
  }
  return errs.length ? 1 : 0;
}
function main(argv = process.argv.slice(2)) {
  const a = require('./_cli').parse(argv, {
    flags: ['--all-warnings'],
    values: ['--fm-dir'],
    variadic: 'files',
  });
  return run_check(
    a.fm_dir || R.default_fm_dir(),
    a.files.length ? a.files : null,
    a.all_warnings
  );
}
module.exports = { run_check, main };
if (require.main === module) C.main(main);

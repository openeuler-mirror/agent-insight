#!/usr/bin/env node
'use strict';
// Filesystem-backed fault-mode catalog. Add a TOML file to register a mode.
const C = require('./_common'),
  R = require('./fault_mode_registry');
const pad = (s, width) =>
  s +
  ' '.repeat(
    Math.max(
      0,
      width -
        [...s].reduce((n, c) => n + (c.codePointAt(0) > 0x2e7f ? 2 : 1), 0)
    )
  );
const left = (s, width) => s + ' '.repeat(Math.max(0, width - C.len(s)));
function cmd_list(dir, as_json = false) {
  const pats = R.load_patterns(dir);
  if (!Object.keys(pats).length) {
    console.error('模式库为空或未找到', dir);
    return 2;
  }
  if (as_json) {
    console.log(
      C.json(
        Object.fromEntries(Object.entries(pats).map(([id, p]) => [id, p.name]))
      )
    );
    return 0;
  }
  for (const cat of ['external', 'internal']) {
    const rows = Object.values(pats).filter((p) => p.category === cat);
    if (!rows.length) continue;
    console.log(`\n## ${R.CATEGORY_CN[cat]}（${cat}）  ${rows.length} 个模式`);
    for (const [dimension_id, dimension] of Object.entries(
      R.FAULT_DIMENSIONS
    )) {
      const members = rows.filter((p) => p.dimension === dimension_id);
      if (!members.length) continue;
      console.log(`  ${dimension.label}维度  ${members.length} 个模式`);
      for (const sub of dimension.subcategories) {
        const items = C.sorted(
          members.filter((p) => p.subcategory === sub),
          (p) => p.id
        );
        if (!items.length) continue;
        console.log(
          `    ${left(items[0].subcategory_cn, 6)} ${left(sub, 6)}  ${items.length} 个`
        );
        for (const p of items)
          console.log(
            `      ${left(p.id, 26)} ${p.name}${{ always: ' [静默故障]', either: ' [可静默]' }[p.silent_fault] ?? ''}`
          );
      }
    }
  }
  console.log(
    `\n合计 ${Object.keys(pats).length} 个模式。明细：fault_modes.js brief --sub <子类> | 定义：fault_modes.js show <id>`
  );
  return 0;
}
function cmd_brief(dir, cat = null, sub = null) {
  const rows = C.sorted(
    Object.values(R.load_patterns(dir)).filter(
      (p) => (!cat || p.category === cat) && (!sub || p.subcategory === sub)
    ),
    (p) => [p.order, p.id]
  );
  if (!rows.length) {
    console.error('无匹配模式');
    return 2;
  }
  console.log(
    pad('fm_id', 26) +
      pad('中文名', 22) +
      pad('静默', 6) +
      pad('信号', 5) +
      '文件'
  );
  for (const p of rows)
    console.log(
      pad(p.id, 26) +
        pad(p.name, 22) +
        pad(R.SILENT_FAULT_SHORT[p.silent_fault] ?? '?', 6) +
        pad(String(p.signals.length), 5) +
        p.path
    );
  console.log(
    `\n${rows.length} 个模式。静默：总是 = 这类故障不带节点级报错（走两级独立证据）；皆有 = 静默或报错都有；从不 = 必带报错。\n取定义：fault_modes.js show <id>`
  );
  return 0;
}
function cmd_show(dir, id, as_json = false) {
  const pats = R.load_patterns(dir),
    p = pats[id];
  if (!p) {
    const near = Object.keys(pats).filter((k) => k.includes(id.split('.')[0]));
    console.error('未找到模式 ' + id);
    if (near.length) console.error('相近：' + near.sort().join(', '));
    return 2;
  }
  if (as_json) console.log(C.json(p, 2));
  else process.stdout.write(R.render(p));
  return 0;
}
function cmd_routing(dir, signal = null) {
  const pats = R.load_patterns(dir),
    vocab = R.signal_vocab() ?? {},
    reg = R.signal_registry(),
    table = R.routing(dir);
  if (signal) {
    const want = R.parse_signals(signal),
      unknown = want.filter(
        (s) => Object.keys(vocab).length && !Object.hasOwn(vocab, s)
      );
    if (unknown.length) {
      console.error(
        `信号 id ${C.repr(unknown)} 不在词表里——signals 只认规则引擎产出的英文 id，中文描述不能用来路由。\n词表：${Object.keys(vocab).join(' / ')}`
      );
      return 2;
    }
    const marks = want.filter((s) => reg?.non_routable_ids().includes(s));
    if (marks.length) {
      console.error(
        `${C.repr(marks)} 是标记信号，不参与路由（只出现在节点视图里，用于排除已恢复的候选）。`
      );
      return 2;
    }
    const hits = R.lookup(dir, signal);
    if (!hits.length)
      console.error(
        `信号 ${C.repr(want)} 没有任何模式的 signals 接住——请看完整路由表后人工挑选：\n`
      );
    else {
      console.log(
        `信号 ${want.join('+')} 命中 ${hits.length} 个模式（按链序）：`
      );
      for (const p of hits)
        console.log(`  ${left(p.id, 26)} ${p.name}  ·  ${p.path}`);
      return 0;
    }
  }
  console.log(
    pad('信号 id', 36) + pad('中文名', 18) + '需评估的模式（按链序）'
  );
  const non = new Set(reg?.non_routable_ids() ?? []);
  for (const [sig, ids] of table)
    console.log(
      pad(sig, 36) +
        pad(vocab[sig] ?? '?', 18) +
        (non.has(sig)
          ? '（标记信号，不参与路由）'
          : ids.join(', ') || '（无人接住）')
    );
  console.log(
    `\n${table.length} 条路由 / ${Object.keys(pats).length} 个模式。反查：fault_modes.js routing --signal <信号 id>`
  );
  return signal === null ? 0 : 2;
}
const cmd_check = (dir, all = false) =>
  require('./validate_fault_modes').run_check(dir, null, all);
function cmd_signals(dir, with_doc = false, as_json = false) {
  const reg = require('./signal_engine').load_signals();
  if (reg.errors.length) {
    console.error('信号注册表有错：');
    for (const e of reg.errors) console.error('  ✗ ' + e);
    return 1;
  }
  if (as_json) {
    console.log(C.json(reg.vocab()));
    return 0;
  }
  const pats = R.load_patterns(dir);
  console.log(
    pad('信号 id', 34) +
      pad('中文名', 20) +
      pad('类别', 11) +
      pad('来源', 11) +
      pad('强度', 6) +
      '接住它的模式（按链序）'
  );
  for (const sig of reg.ordered()) {
    const who = Object.keys(pats).filter((id) =>
        pats[id].signals.includes(sig.id)
      ),
      ids = R._by_chain(pats, who).map((p) => p.id),
      tail = !sig.routable
        ? '（标记信号，不参与路由）'
        : ids.join(', ') || '（无人接住）';
    console.log(
      pad(sig.id, 36) +
        pad(sig.name, 20) +
        pad(sig.kind, 11) +
        pad(sig.source || '—', 11) +
        pad(sig.strength != null ? sig.strength.toFixed(2) : '—', 6) +
        tail
    );
    if (with_doc)
      console.log(
        `      ${sig.doc}${sig.requires.length ? '；requires ' + sig.requires.join('/') : ''}  [${sig.path}]`
      );
  }
  console.log(
    `\n共 ${reg.ordered().length} 个信号（${reg.routable_ids().length} 个可路由），来自 scripts/signals/*.js。新增或删除信号只动那个文件，再跑 validate_fault_modes.js。写法见 references/signals.md`
  );
  return 0;
}
function cmd_suggest(dir, output) {
  let out;
  try {
    out = C.read(output);
  } catch (e) {
    console.error(`读不了 ${output}: ${e.message}`);
    return 2;
  }
  const found = {};
  for (const item of Array.isArray(out) ? out : [])
    for (const fm of item.fm_list ?? []) {
      const ft = C.str(fm.fm_type || '');
      if (R.is_custom(ft)) {
        found[ft] ??= [];
        found[ft].push(C.slice(C.str(fm.note || ''), 0, 60));
      }
    }
  if (!Object.keys(found).length) {
    console.log('本次没有使用词表外模式。');
    return 0;
  }
  console.log(
    `本次用到 ${Object.keys(found).length} 个词表外模式（建议沉淀为正式模式）：`
  );
  for (const ft of Object.keys(found).sort()) {
    const notes = found[ft];
    console.log(`\n  ${ft}  (${notes.length} 条)`);
    for (const n of notes.slice(0, 3)) console.log('    - ' + n);
  }
  console.log(
    '\n沉淀方法见 references/fault-modes/schema.md 的「新增一个模式」。'
  );
  return 0;
}
function cmd_rules(dir) {
  const p = C.path.join(dir, 'rules.md');
  if (!C.fs.existsSync(p)) {
    console.error('未找到 ' + p);
    return 2;
  }
  console.log(C.fs.readFileSync(p, 'utf8'));
  return 0;
}
function main(argv = process.argv.slice(2)) {
  let dir = R.default_fm_dir();
  if (argv[0] === '--fm-dir') {
    dir = argv[1];
    argv = argv.slice(2);
  } else if (argv[0]?.startsWith('--fm-dir=')) {
    dir = argv[0].slice(9);
    argv = argv.slice(1);
  }
  const cmd = argv[0],
    parse = require('./_cli').parse,
    a = argv.slice(1);
  switch (cmd) {
    case 'list':
      return cmd_list(dir, parse(a, { flags: ['--json'] }).json);
    case 'brief': {
      const o = parse(a, {
        values: ['--cat', '--sub'],
        choices: { cat: ['external', 'internal'] },
      });
      return cmd_brief(dir, o.cat, o.sub);
    }
    case 'show': {
      const o = parse(a, { flags: ['--json'], positionals: ['fm_id'] });
      return cmd_show(dir, o.fm_id, o.json);
    }
    case 'routing':
      return cmd_routing(
        dir,
        parse(a, { values: ['--signal'] }).signal ?? null
      );
    case 'check':
      return cmd_check(
        dir,
        parse(a, { flags: ['--all-warnings'] }).all_warnings
      );
    case 'signals': {
      const o = parse(a, { flags: ['--doc', '--json'] });
      return cmd_signals(dir, o.doc, o.json);
    }
    case 'rules':
      parse(a);
      return cmd_rules(dir);
    case 'suggest':
      return cmd_suggest(
        dir,
        parse(a, { values: ['--output'], required: ['output'] }).output
      );
    default:
      C.fail('invalid command: ' + (cmd ?? ''), 2);
  }
}
module.exports = {
  pad,
  cmd_list,
  cmd_brief,
  cmd_show,
  cmd_routing,
  cmd_check,
  cmd_signals,
  cmd_suggest,
  cmd_rules,
  main,
};
if (require.main === module) C.main(main);

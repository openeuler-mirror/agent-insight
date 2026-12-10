#!/usr/bin/env node
'use strict';
const C = require('./_common'),
  R = require('./fault_mode_registry');
const { isObject: obj, truth: yes, str, repr } = C;
const LEVELS = ['高', '中', '低'],
  LIFECYCLE = ['active', 'repaired', 'recurred'];
const FIX_DIMENSION_LABELS = require('../assets/fix-dimensions.json');
const EARLY_EXCLUSION = '初筛排除';
const FINDING_FIELDS = [
  'fm_type',
  'name',
  'summary',
  'level',
  'confidence',
  'lifecycle',
  'silent',
  'development',
  'impacts',
  'evidence',
  'fix',
];
const valid_text = (v) => typeof v === 'string' && !!v.trim();
const exact = (v, keys) =>
  obj(v) && C.equal(Object.keys(v).sort(), [...keys].sort());
const norm = (s) =>
  str(s)
    .trim()
    .split(/[\s\x1c-\x1f]+/u)
    .join(' ');
const event_text = (e) =>
  ['input', 'belief', 'output', 'error']
    .map((k) => str(yes(e[k]) ? e[k] : ''))
    .join('\n');
const quote_ok = (ref, ev) =>
  ev != null &&
  !!norm(ref.quote || '') &&
  norm(event_text(ev)).includes(norm(ref.quote || ''));
const fmlib_ok = (ft, known) => R.is_legal_type(ft, known);
function load_fm(dir) {
  if (!C.fs.existsSync(dir) || !C.fs.statSync(dir).isDirectory())
    return [null, {}, '模式库目录不存在：' + dir];
  let p;
  try {
    p = R.load_patterns(dir);
  } catch (e) {
    return [null, {}, `模式库读取失败：${e.name}: ${e.message}`];
  }
  return Object.keys(p).length
    ? [new Set(Object.keys(p)), p, '']
    : [null, {}, `模式库为空（${dir} 下没有 *.toml）`];
}
function valid_quotes(
  quotes,
  events,
  min_step = null,
  require_explanation = false
) {
  if (!Array.isArray(quotes) || quotes.length < 1 || quotes.length > 5)
    return false;
  for (const r of quotes) {
    if (
      !exact(
        r,
        require_explanation
          ? ['event_id', 'quote', 'explanation']
          : ['event_id', 'quote']
      ) ||
      typeof r.event_id !== 'string' ||
      !valid_text(r.quote) ||
      (require_explanation && !valid_text(r.explanation))
    )
      return false;
    const e = events[r.event_id];
    if (
      e == null ||
      !quote_ok(r, e) ||
      (min_step != null &&
        (!Number.isInteger(e.step_index) || e.step_index < min_step))
    )
      return false;
  }
  return true;
}
function early_exclusion_error(c, events) {
  if (c.level !== EARLY_EXCLUSION) return null;
  const reason = c.reason;
  if (
    !valid_text(reason) ||
    c.confirmed !== false ||
    !C.equal(c.disposition, { status: 'excluded', reason })
  )
    return '初筛排除须提供理由，并标为未确认和已排除';
  return valid_quotes(c.exclusion_evidence, events)
    ? null
    : '初筛排除须提供可核对的轨迹原文 exclusion_evidence';
}
function check_candidates(file, out, strict = false, events = {}) {
  if (!C.fs.existsSync(file))
    return [
      false,
      `候选列表不存在：${file}（[S3.3] 合并落盘、[S4.4] 回写结论；无候选也要落盘 []）`,
    ];
  let data;
  try {
    data = C.read(file);
  } catch (e) {
    return [false, '候选列表不是合法 JSON：' + e.message];
  }
  const cands = obj(data) ? data.candidates : data;
  if (!Array.isArray(cands))
    return [false, '候选列表须是数组（或含 candidates 数组的对象）'];
  const errs = [],
    confirmed = new Set(),
    by_candidate = new Map(),
    reported = new Set(),
    published = new Set();
  let n_conf = 0;
  for (const item of out)
    if (obj(item) && Array.isArray(item.fm_list))
      for (const f of item.fm_list)
        if (
          obj(f) &&
          Number.isInteger(item.step_index) &&
          typeof f.fm_type === 'string'
        )
          published.add(JSON.stringify([item.step_index, f.fm_type]));
  for (const [i, c] of cands.entries()) {
    if (!obj(c)) {
      errs.push(`候选 ${i}: 不是对象`);
      continue;
    }
    const ft = c.fm_id || c.fm_type,
      tag = ft ? `候选 ${i}(${str(ft)})` : `候选 ${i}`;
    if (!ft || typeof ft !== 'string') errs.push(tag + ': 缺 fm_id');
    const step = c.step_index;
    if (!Number.isInteger(step) || step < 0) {
      errs.push(tag + ': step_index 须为非负整数');
      continue;
    }
    if (typeof ft !== 'string' || !ft) continue;
    const key = JSON.stringify([step, ft]),
      problem = early_exclusion_error(c, events ?? {});
    if (problem) errs.push(tag + ': ' + problem);
    if (c.level === EARLY_EXCLUSION && published.has(key))
      errs.push(tag + ': 初筛排除的步骤和模式不得纳入最终清单');
    const conf = c.confirmed;
    if (typeof conf !== 'boolean')
      errs.push(
        tag + ': 缺 confirmed（true/false）——候选的生死只由 [S4] 闸门决定'
      );
    else if (conf) {
      n_conf++;
      confirmed.add(key);
    } else if (!str(c.reason || c.verdict || '').trim())
      errs.push(tag + ': 未确认却没写 reason（否决理由必须留痕）');
    if (strict || Object.hasOwn(c, 'disposition')) {
      const cid = c.candidate_id,
        d = c.disposition;
      if (typeof cid !== 'string' || !cid.trim() || by_candidate.has(cid)) {
        errs.push(tag + ': candidate_id 缺失或重复');
        continue;
      }
      if (!obj(d)) {
        errs.push(tag + ': 缺 disposition');
        continue;
      }
      by_candidate.set(cid, d);
      const status = d.status;
      if (!['reported', 'repaired', 'duplicate', 'excluded'].includes(status))
        errs.push(tag + ': disposition.status 无效');
      else if (status === 'reported') {
        if (conf !== true || reported.has(key))
          errs.push(tag + ': 纳入需已确认，且同一问题只能有一条主候选');
        reported.add(key);
      } else if (
        typeof d.reason !== 'string' ||
        !d.reason.trim() ||
        (status === 'repaired' && conf !== true)
      )
        errs.push(tag + ': 排除须说明原因；已修复须先确认');
    }
  }
  for (const [cid, d] of by_candidate)
    if (
      d.status === 'duplicate' &&
      (typeof d.related_candidate_id !== 'string' ||
        !['reported', 'repaired'].includes(
          by_candidate.get(d.related_candidate_id)?.status
        ))
    )
      errs.push(cid + ': 合并须指向已纳入或已修复的主候选');
  if (
    (strict || by_candidate.size) &&
    !C.equal([...reported].sort(), [...published].sort())
  )
    errs.push('候选处置与最终清单不一致');
  for (const [step, ft] of C.sorted(
    [...published].filter((k) => !confirmed.has(k)).map(JSON.parse)
  ))
    errs.push(
      `step ${step}/${ft}: 清单里的确认条目在候选列表里没有已确认候选——确认只能来自 [S4] 闸门`
    );
  return errs.length
    ? [false, errs.slice(0, 4).join('; ')]
    : [true, `${cands.length} 条候选，${n_conf} 条确认`];
}
const valid_summary = (s) =>
  Array.isArray(s) && s.length >= 2 && s.length <= 3 && s.every(valid_text);
function check_point(p, steps) {
  if (!exact(p, ['step_index', 'event_id', 'note']))
    return '只接受 step_index、event_id、note';
  if (
    !Number.isInteger(p.step_index) ||
    !Object.hasOwn(steps, p.step_index) ||
    typeof p.event_id !== 'string' ||
    p.event_id !== str(steps[p.step_index].event_id)
  )
    return '未指向同一个真实轨迹步骤和事件';
  return valid_text(p.note) ? null : '缺少说明';
}
function check_development(d, pattern, manifestation, steps) {
  if (
    !obj(d) ||
    Object.keys(d).some(
      (k) => !Object.hasOwn(R.DEVELOPMENT_ROLES, k) && k !== 'additional_points'
    )
  )
    return [
      'development 必须是四角色对象，只允许声明的角色与 additional_points',
    ];
  const definitions = R.timeline_definition_errors(pattern.timeline ?? {});
  if (definitions.length) return definitions;
  const errors = [],
    located = {};
  for (const role of Object.keys(R.DEVELOPMENT_ROLES)) {
    if (!Object.hasOwn(d, role)) {
      if (R.REQUIRED_DIAGNOSIS_ROLES.includes(role))
        errors.push('缺少必填的发展角色 ' + role);
      continue;
    }
    const p = d[role];
    if (role === 'root_cause' && p === null && R.allows_unlocated_root(pattern))
      continue;
    const problem = check_point(p, steps);
    if (problem) {
      errors.push(`发展角色 ${role} ${problem}`);
      continue;
    }
    located[role] = p.step_index;
    if (role === 'manifestation' && located[role] !== manifestation)
      errors.push('故障现象必须与故障分组的显现步一致');
    else if (located[role] > manifestation)
      errors.push(`发展角色 ${role} 不得晚于故障现象`);
  }
  if (Object.hasOwn(located, 'direct_cause'))
    for (const role of ['trigger', 'root_cause'])
      if (Object.hasOwn(located, role) && located[role] > located.direct_cause)
        errors.push(`发展角色 ${role} 不得晚于直接原因`);
  const nodes = d.additional_points ?? [];
  if (!Array.isArray(nodes))
    return [...errors, 'additional_points 须为附加单点数组'];
  const custom = R.timeline_nodes(pattern),
    order = Object.fromEntries(R.timeline_order(pattern).map((k, i) => [k, i])),
    required = Object.keys(custom).filter((k) => custom[k].required === true),
    seen = new Set();
  let prev_step = -1,
    prev_rank = -1;
  for (const n of nodes) {
    if (!exact(n, ['kind', 'step_index', 'event_id', 'note'])) {
      errors.push('每个发展节点只接受 kind、step_index、event_id、note');
      continue;
    }
    const { kind, step_index: step } = n;
    if (
      typeof kind !== 'string' ||
      !Object.hasOwn(order, kind) ||
      Object.hasOwn(R.DEVELOPMENT_ROLES, kind)
    ) {
      errors.push('未声明的发展节点类别 ' + repr(kind));
      continue;
    }
    if (seen.has(kind) && kind !== 'progression')
      errors.push(`发展节点 ${kind} 只允许出现一次`);
    seen.add(kind);
    const problem = check_point(
      { step_index: step, event_id: n.event_id, note: n.note },
      steps
    );
    if (problem) {
      errors.push(`发展节点 ${kind} ${problem}`);
      continue;
    }
    const rank = order[kind],
      conflicts = Object.entries(located).some(
        ([r, a]) =>
          Object.hasOwn(order, r) &&
          ((order[r] < rank && a > step) || (order[r] > rank && a < step))
      );
    if (
      rank < prev_rank ||
      step < prev_step ||
      step > manifestation ||
      conflicts
    )
      errors.push(`发展节点 ${kind} 不符合模式顺序或轨迹步序`);
    prev_step = step;
    prev_rank = rank;
  }
  for (const kind of required.filter((k) => !seen.has(k)).sort())
    errors.push('缺少必填的发展节点 ' + kind);
  return errors;
}
function check_development_evidence(d, evidence, events) {
  const errors = [],
    referenced = new Set(evidence.map((e) => e.event_id));
  for (const role of ['trigger', 'direct_cause'])
    if (yes(d[role]) && !referenced.has(d[role].event_id))
      errors.push(`发展角色 ${role} 须在判定依据中引用对应事件`);
  if (d.root_cause === null) {
    const id = d.manifestation.event_id,
      original = norm(
        ['input', 'output', 'error']
          .map((k) => str(yes(events[id][k]) ? events[id][k] : ''))
          .join('\n')
      );
    if (
      !evidence.some(
        (r) => r.event_id === id && original.includes(norm(r.quote))
      )
    )
      errors.push(
        '外部故障未定位根因时，判定依据须引用显现事件的原始输入、输出或错误'
      );
  }
  return errors;
}
function check_impacts(impacts, earliest_step, events) {
  if (!Array.isArray(impacts) || !impacts.length)
    return ['impacts 须为非空数组；没有可核对的故障影响时省略'];
  const errs = [];
  for (const [i, item] of impacts.entries())
    if (
      !exact(item, ['kind', 'summary', 'evidence']) ||
      !['observed', 'risk'].includes(item.kind) ||
      !valid_text(item.summary)
    )
      errs.push(`第 ${i + 1} 条影响须包含 kind、summary、evidence`);
    else if (!valid_quotes(item.evidence, events, earliest_step))
      errs.push(
        `第 ${i + 1} 条影响须引用故障发生当步或后续事件的 1–5 条可核对原文`
      );
  return errs;
}
function check_fix(fix) {
  if (!exact(fix, ['actions', 'verification']))
    return ['fix 只接受 actions 和 verification'];
  const errs = [];
  if (!Array.isArray(fix.actions) || !fix.actions.length)
    errs.push('fix.actions 须包含至少一条修复建议');
  else
    for (const [i, item] of fix.actions.entries())
      if (!exact(item, ['dimension', 'action']) || !valid_text(item.action))
        errs.push(`第 ${i + 1} 条建议须包含 dimension 和非空 action`);
      else if (
        typeof item.dimension !== 'string' ||
        !Object.hasOwn(FIX_DIMENSION_LABELS, item.dimension)
      )
        errs.push(
          `第 ${i + 1} 条建议的 dimension 须为 ${Object.keys(FIX_DIMENSION_LABELS).join(', ')} 之一`
        );
  if (!valid_text(fix.verification))
    errs.push('fix.verification 须提供一条复测通过标准');
  return errs;
}
function print_results(results) {
  for (const [name, ok, msg] of results)
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${msg}`);
  const failed = results.filter((r) => !r[1]).length;
  console.log();
  console.log(failed ? `${failed} 项未通过` : '全部通过');
  return failed;
}
function main(argv = process.argv.slice(2)) {
  const a = require('./_cli').parse(argv, {
    flags: ['--expect-faults', '--require-disposition'],
    values: ['--trajectory', '--output', '--fm', '--nodes', '--candidates'],
    required: ['trajectory', 'output'],
  });
  if (a.require_disposition && !a.candidates)
    C.fail('--require-disposition requires --candidates', 2);
  const traj = C.read(a.trajectory),
    out = C.read(a.output),
    [ids, patterns, fm_err] = load_fm(a.fm || R.default_fm_dir()),
    results = [],
    events = traj.events ?? [],
    by_step = Object.fromEntries(events.map((e) => [e.step_index, e])),
    by_id = Object.fromEntries(events.map((e) => [str(e.event_id), e]));
  if (!Array.isArray(out)) {
    print_results([['CHECK1 结构', false, 'output.json 顶层数组']]);
    return 2;
  }
  if (!out.length) {
    results.push([
      'CHECK1 结构',
      !a.expect_faults,
      '空清单（未确认故障）' +
        (a.expect_faults ? '——但 --expect-faults 指定了应有故障' : ''),
    ]);
    if (a.candidates)
      results.push([
        'CHECK13 候选留痕',
        ...check_candidates(a.candidates, out, a.require_disposition, by_id),
      ]);
    return print_results(results) ? 2 : 0;
  }
  results.push(
    ['CHECK1 结构', true, `${out.length} 个显现节点`],
    [
      'CHECK0 模式库',
      ids !== null,
      ids !== null ? `${ids.size} 个模式，时间线节点由各模式定义` : fm_err,
    ]
  );
  const bad = Object.fromEntries(
      [
        'CHECK2',
        'CHECK3',
        'CHECK4',
        'CHECK9',
        'CHECK12',
        'CHECK14',
        'CHECK15',
      ].map((k) => [k, []])
    ),
    seen = new Set(),
    steps_seen = new Set();
  let n_fm = 0,
    n_repaired = 0;
  for (const item of out) {
    if (!obj(item)) {
      bad.CHECK2.push('报告分组须为对象');
      continue;
    }
    const step = item.step_index ?? null,
      eid = str(item.event_id || ''),
      ev = Number.isInteger(step) ? by_step[step] : null;
    if (ev == null || str(ev.event_id) !== eid) {
      bad.CHECK2.push(`step ${str(step)}: event_id 与轨迹不匹配`);
      continue;
    }
    if (steps_seen.has(step))
      bad.CHECK2.push(
        `step ${step}: 同一节点被拆成多条（应合并进同一 fm_list）`
      );
    steps_seen.add(step);
    const fms = item.fm_list;
    if (!Array.isArray(fms) || !fms.length) {
      bad.CHECK2.push(`step ${step}: fm_list 为空`);
      continue;
    }
    for (const fm of fms) {
      if (!obj(fm)) {
        bad.CHECK2.push(`step ${step}: 故障须为对象`);
        continue;
      }
      n_fm++;
      const ft = str(yes(fm.fm_type) ? fm.fm_type : ''),
        tag = `step ${step}/${ft}`,
        key = JSON.stringify([step, ft]);
      if (
        !valid_text(fm.name) ||
        Object.keys(fm).some((k) => !FINDING_FIELDS.includes(k))
      )
        bad.CHECK2.push(tag + ': 故障须有标题且只允许协议规定的字段');
      if (!valid_summary(fm.summary))
        bad.CHECK2.push(
          tag + ': summary 须包含 2–3 句面向用户的说明，每项为非空文本'
        );
      if (typeof fm.fm_type !== 'string' || (ids?.size && !fmlib_ok(ft, ids)))
        bad.CHECK2.push(tag + ': fm_type 不在词表，也不是 custom.<名称> 形态');
      if (!LEVELS.includes(fm.level)) bad.CHECK2.push(tag + ': level 非法');
      if (seen.has(key)) bad.CHECK2.push(tag + ': (step, fm_type) 重复');
      seen.add(key);
      const conf = fm.confidence,
        lc = fm.lifecycle;
      if (!LEVELS.includes(conf))
        bad.CHECK4.push(tag + ': confidence 非法（应为 高/中/低）');
      if (typeof lc !== 'string' || !LIFECYCLE.includes(lc))
        bad.CHECK4.push(tag + ': lifecycle 非法');
      else if (lc === 'repaired') {
        n_repaired++;
        if (conf === '高')
          bad.CHECK4.push(tag + ': repaired 条目可信度不得为 高');
      }
      if (typeof fm.silent !== 'boolean')
        bad.CHECK4.push(tag + ': silent 必须为布尔');
      for (const m of check_fix(fm.fix)) bad.CHECK9.push(tag + ': ' + m);
      const development = fm.development,
        derr = check_development(
          development,
          patterns[ft] ?? {},
          step,
          by_step
        );
      for (const m of derr) bad.CHECK15.push(tag + ': ' + m);
      if (!valid_quotes(fm.evidence, by_id, null, true))
        bad.CHECK3.push(
          tag +
            ': evidence 须包含 1–5 条判定依据，每条提供 explanation 和可核对的轨迹原文'
        );
      else if (!derr.length)
        for (const m of check_development_evidence(
          development,
          fm.evidence,
          by_id
        ))
          bad.CHECK15.push(tag + ': ' + m);
      if (Object.hasOwn(fm, 'impacts') && !derr.length)
        for (const m of check_impacts(
          fm.impacts,
          (development.root_cause || development.manifestation).step_index,
          by_id
        ))
          bad.CHECK14.push(tag + ': ' + m);
    }
  }
  results.push(
    [
      'CHECK2 节点/词表/严重度/标题/摘要/去重',
      !bad.CHECK2.length,
      bad.CHECK2.length ? bad.CHECK2.slice(0, 4).join('; ') : `${n_fm} 条 fm`,
    ],
    [
      'CHECK3 判定依据',
      !bad.CHECK3.length,
      bad.CHECK3.length ? bad.CHECK3.slice(0, 3).join('; ') : '合法',
    ],
    [
      'CHECK4 confidence/lifecycle/silent',
      !bad.CHECK4.length,
      bad.CHECK4.length
        ? bad.CHECK4.slice(0, 3).join('; ')
        : `repaired ${n_repaired} 条`,
    ],
    [
      'CHECK9 fix',
      !bad.CHECK9.length,
      bad.CHECK9.length ? bad.CHECK9.slice(0, 3).join('; ') : '齐全',
    ]
  );
  if (a.nodes && !bad.CHECK2.length) {
    const nodes = C.read(a.nodes),
      node_err = Object.fromEntries(
        (nodes.steps ?? []).map((s) => [s.step_index, yes(s.error)])
      );
    for (const item of out)
      for (const fm of item.fm_list ?? []) {
        const ms = item.step_index,
          tag = `step ${ms}/${str(fm.fm_type)}`;
        if (!Object.hasOwn(node_err, ms))
          bad.CHECK12.push(
            tag +
              ': 显现点 step 不在 nodes 视图中——--nodes 要给覆盖该步的视图（如 trajectory.js <轨迹> nodes --level 2 --out nodes_L2.json）'
          );
        else if (yes(fm.silent) !== !node_err[ms])
          bad.CHECK12.push(
            `${tag}: silent=${str(fm.silent)} 但 nodes 视图该步 error=${str(node_err[ms])}（机械规则：显现点有报错→非静默）`
          );
      }
    results.push([
      'CHECK12 silent 机械一致性',
      !bad.CHECK12.length,
      bad.CHECK12.length ? bad.CHECK12.slice(0, 3).join('; ') : '合法',
    ]);
  }
  if (a.candidates && !bad.CHECK2.length)
    results.push([
      'CHECK13 候选留痕',
      ...check_candidates(a.candidates, out, a.require_disposition, by_id),
    ]);
  for (const [key, title, limit] of [
    ['CHECK14', '故障影响', 3],
    ['CHECK15', '发展过程', 4],
  ])
    results.push([
      key + ' ' + title,
      !bad[key].length,
      bad[key].length ? bad[key].slice(0, limit).join('; ') : '合法',
    ]);
  if (n_repaired)
    results.push([
      'W  repaired 条目提示',
      true,
      `${n_repaired} 条 repaired——通常应保留在候选列表并标记 repaired，不进最终清单`,
    ]);
  return print_results(results) ? 2 : 0;
}
module.exports = {
  LEVELS,
  LIFECYCLE,
  FIX_DIMENSION_LABELS,
  EARLY_EXCLUSION,
  FINDING_FIELDS,
  fmlib_ok,
  load_fm,
  early_exclusion_error,
  check_candidates,
  norm,
  event_text,
  quote_ok,
  valid_text,
  valid_summary,
  check_point,
  check_development,
  valid_quotes,
  check_development_evidence,
  check_impacts,
  check_fix,
  print_results,
  main,
};
if (require.main === module) C.main(main);

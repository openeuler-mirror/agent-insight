#!/usr/bin/env node
'use strict';
// Optional Agent Insight adapter. Run in the diagnosis run directory.
const C = require('./_common'),
  R = require('./fault_mode_registry'),
  T = require('./trajectory'),
  V = require('./verify_output');
const { convert } = require('./trace_bundle_to_trajectory'),
  { spawnSync } = require('node:child_process'),
  { randomUUID } = require('node:crypto');
function read(name) {
  if (
    !C.fs.existsSync(name) ||
    C.fs.lstatSync(name).isSymbolicLink() ||
    !C.fs.statSync(name).isFile()
  )
    C.fail('缺少有效的 ' + name);
  return C.read(name);
}
function publish(name, value) {
  const temp = C.path.join('.', `.diagnosis-${randomUUID()}.tmp`);
  C.fs.writeFileSync(temp, C.json(value), { flag: 'wx', mode: 0o600 });
  try {
    try {
      C.fs.linkSync(temp, name);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (!C.equal(read(name), value)) C.fail(name + ' 与已发布快照冲突');
    }
  } finally {
    C.fs.unlinkSync(temp);
  }
}
function script(name, ...args) {
  const r = spawnSync(
    process.execPath,
    [C.path.join(__dirname, name), ...args],
    { encoding: 'utf8', maxBuffer: 4 * 1024 ** 2 }
  );
  if (r.error) throw r.error;
  if (r.status) C.fail(C.slice(r.stderr || r.stdout, -2400));
  return r.stdout;
}
function complete_empty_scan(initial) {
  publish('candidates.json', initial);
  publish('output.json', []);
  publish('review.json', initial);
}
const identity = (c) =>
  c.candidate_id || JSON.stringify([c.step_index, c.fm_id]);
function submit(stage, require_disposition = false, prepare_views = false) {
  if (stage === 'prepare') {
    const t = convert(read('bundle.json'));
    if (!t.events.length) C.fail('轨迹没有可诊断的采集事件');
    publish('trajectory.json', t);
    return;
  }
  let trajectory = read('trajectory.json');
  const events = trajectory.events;
  if (stage === 'profile') {
    if (prepare_views) {
      const l1 = T.build_view(trajectory, 1),
        l2 = T.build_view(trajectory, 2);
      publish('nodes_L1.json', l1);
      publish('nodes_L2.json', l2);
      let index = '';
      const log = console.log;
      console.log = (...a) => {
        index += a.join(' ') + '\n';
      };
      try {
        if (trajectory.goal) {
          console.log('采集的任务原文：');
          console.log(trajectory.goal);
          console.log();
        }
        T.render(l2);
      } finally {
        console.log = log;
      }
      C.fs.writeFileSync('scan-index.txt', index);
    }
    const view = read('nodes_L1.json');
    if (!Array.isArray(view.steps)) C.fail('节点视图缺少 steps');
    publish('profile.json', {
      eventCount: events.length,
      l1Count: view.steps.length,
      agents: C.counter(events.map((e) => e.agent_name)),
      tools: C.counter(
        events.filter((e) => C.truth(e.meta.tool)).map((e) => e.meta.tool)
      ),
    });
    return;
  }
  read('profile.json');
  const initial = stage !== 'scan' ? read('scan.json') : null;
  if (stage === 'verify' && initial.every((c) => c.level === V.EARLY_EXCLUSION))
    complete_empty_scan(initial);
  const candidates = read('candidates.json');
  if (!Array.isArray(candidates)) C.fail('candidates.json 必须为数组');
  const keys = new Set(),
    by_id = Object.fromEntries(events.map((e) => [C.str(e.event_id), e]));
  for (const c of candidates) {
    if (
      !C.isObject(c) ||
      typeof c.fm_id !== 'string' ||
      typeof c.note !== 'string'
    )
      C.fail('候选缺少模式或说明');
    const key = [c.step_index, c.fm_id],
      id =
        stage === 'scan' || !require_disposition
          ? JSON.stringify(key)
          : c.candidate_id;
    if (
      !Number.isInteger(key[0]) ||
      key[0] < 0 ||
      key[0] >= events.length ||
      !key[1] ||
      (require_disposition && typeof c.candidate_id !== 'string') ||
      keys.has(id)
    )
      C.fail('候选定位重复或无效 ' + C.tuple(key));
    keys.add(id);
    const problem = V.early_exclusion_error(c, by_id);
    if (problem) C.fail(C.tuple(key) + ': ' + problem);
  }
  if (stage === 'scan') {
    if (
      require_disposition &&
      candidates.some((c) => c.candidate_id !== `${c.step_index}:${c.fm_id}`)
    )
      C.fail('初筛候选 ID 必须为 step_index:fm_id');
    publish('scan.json', candidates);
    return;
  }
  const early = (cs) =>
    Object.fromEntries(
      cs
        .filter((c) => c.level === V.EARLY_EXCLUSION)
        .map((c) => [identity(c), c])
    );
  if (!C.equal(early(initial), early(candidates)))
    C.fail('已发布的初筛排除项须原样保留，不得重新核查');
  if (
    require_disposition ||
    initial.some((c) => Object.hasOwn(c, 'candidate_id'))
  ) {
    const ids = (cs) =>
      Object.fromEntries(cs.map((c) => [c.candidate_id, c.step_index]));
    const a = ids(initial),
      b = ids(candidates);
    if (
      Object.keys(a).length !== initial.length ||
      Object.keys(b).length !== candidates.length ||
      !C.equal(a, b)
    )
      C.fail('核查须保留所有初筛候选的 ID 和显现步骤');
  } else if (
    !C.equal(
      C.counter(initial.map((c) => c.step_index)),
      C.counter(candidates.map((c) => c.step_index))
    )
  )
    C.fail('核查列表与初筛候选的显现节点不一致');
  for (const c of candidates)
    if (
      typeof c.confirmed !== 'boolean' ||
      (!c.confirmed && !C.truth(c.reason))
    )
      C.fail('候选缺少核查结论或理由');
  if (stage === 'review') {
    if (require_disposition) {
      const out = read('output.json');
      if (!Array.isArray(out)) C.fail('最终清单草稿须为数组');
      const [ok, message] = V.check_candidates(
        'candidates.json',
        out,
        true,
        by_id
      );
      if (!ok) C.fail(message);
    }
    publish('review.json', candidates);
    return;
  }
  if (!C.equal(read('review.json'), candidates))
    C.fail('核查快照与最终候选不一致');
  trajectory = read('trajectory.json');
  if (!C.equal(convert(read('bundle.json')), trajectory))
    C.fail('归一化轨迹与输入不一致');
  script(
    'trajectory.js',
    'trajectory.json',
    'nodes',
    '--level',
    '2',
    '--out',
    'verify-nodes.json'
  );
  const confirmed = new Set(
      candidates
        .filter((c) => c.confirmed)
        .map((c) => JSON.stringify([c.step_index, c.fm_id]))
    ),
    output = read('output.json');
  for (const g of output)
    for (const f of g.fm_list)
      if (!confirmed.has(JSON.stringify([g.step_index, f.fm_type])))
        C.fail('显现点与已确认候选不一致');
  const log = script(
      'verify_output.js',
      '--trajectory',
      'trajectory.json',
      '--output',
      'output.json',
      '--nodes',
      'verify-nodes.json',
      '--candidates',
      'candidates.json',
      ...(require_disposition ? ['--require-disposition'] : [])
    ),
    validation = { passed: true, checks: C.lines(log) },
    modes = C.unique(output.flatMap((g) => g.fm_list.map((f) => f.fm_type)));
  if (modes.length) {
    const p = R.load_patterns();
    validation.developmentNodes = Object.fromEntries(
      modes
        .sort()
        .map((mode) => [
          mode,
          Object.fromEntries(
            Object.entries(R.timeline_nodes(p[mode] ?? {})).map(([key, n]) => [
              key,
              {
                category: n.category,
                label: n.label === undefined ? n.category : n.label,
              },
            ])
          ),
        ])
    );
  }
  publish('validation.json', validation);
  console.log('诊断产物校验通过。');
}
function main(argv = process.argv.slice(2)) {
  const a = require('./_cli').parse(argv, {
    flags: ['--require-disposition', '--prepare-views'],
    positionals: ['stage'],
    choices: { stage: ['prepare', 'profile', 'scan', 'review', 'verify'] },
  });
  submit(a.stage, a.require_disposition, a.prepare_views);
}
module.exports = { read, publish, script, complete_empty_scan, submit, main };
if (require.main === module) C.main(main);

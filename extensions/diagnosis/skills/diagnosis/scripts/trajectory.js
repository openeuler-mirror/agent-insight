'use strict';
const C = require('./_common'),
  E = require('./signal_engine'),
  CLI = require('./_cli');
const {
  str,
  truth,
  len,
  slice,
  sorted,
  unique,
  repr,
  read,
  write,
  json,
  rx,
  match,
  fail,
} = C;
const EXIT_HINT = rx('(?:exit:|EXIT_CODE=|exit code[:=])\\s*([1-9]\\d*)', 'i');
function load(file) {
  const data = read(file);
  if (!Object.hasOwn(data, 'events'))
    fail('输入不是归一化 trajectory.json（缺少 events）。');
  return data;
}
const scan_rules = (events, { goal = '' } = {}) =>
  E.scan(events, E.load_signals(), { goal });
function scan_v1_candidates(events, raw_hits = null, { goal = '' } = {}) {
  const reg = E.load_signals(),
    raw = raw_hits ?? E.scan(events, reg, { goal }),
    nonMerge = reg.non_merge_keys(),
    merged = new Map();
  for (const c of raw) {
    const s = c.step_index;
    if (!merged.has(s))
      merged.set(s, {
        step_index: s,
        event_id: c.event_id,
        source: c.source,
        rules: [],
        strength: 0,
        quote: c.quote,
      });
    const m = merged.get(s);
    m.rules = unique([...m.rules, ...c.rules]).sort();
    m.strength = Math.max(m.strength, c.strength);
    if (c.source === 'hard_error') m.source = 'hard_error';
    if (!m.quote || len(c.quote) > len(m.quote)) m.quote = c.quote;
  }
  const clustered = [];
  for (const s of [...merged.keys()].sort((a, b) => a - b)) {
    const m = merged.get(s),
      last = clustered.at(-1);
    if (last) {
      const shared = last.rules.filter(
        (r) => m.rules.includes(r) && !nonMerge.has(r)
      );
      if (s - last._last_step <= 2 && shared.length) {
        last._last_step = s;
        last.cluster_steps.push(s);
        last.rules = unique([...last.rules, ...m.rules]).sort();
        last.strength = Math.max(last.strength, m.strength);
        if (m.source === 'hard_error') last.source = 'hard_error';
        continue;
      }
    }
    m._last_step = s;
    m.cluster_steps = [s];
    clustered.push(m);
  }
  const out = [],
    ctx = new E.MergeCtx(events);
  for (const m of clustered) {
    E.init_markers(m, reg);
    m.candidate_id = 'C' + String(m.step_index + 1).padStart(3, '0');
    m.cluster_size = m.cluster_steps.length;
    delete m._last_step;
    E.apply_post_merge(m, ctx, reg);
    m.lane = m.source === 'hard_error' ? 'hard' : 'silent';
    out.push(m);
  }
  out.sort((a, b) => b.strength - a.strength || a.step_index - b.step_index);
  out.forEach((c, i) => (c.rank = i + 1));
  return out;
}
const collapse = (s) =>
  str(s || '')
    .split(/[\s\x1c-\x1f]+/u)
    .filter(Boolean)
    .join(' ');
function is_journal(events) {
  for (let i = 1; i < events.length; i++) {
    const input = slice(collapse(events[i].input), 0, 40),
      prev = slice(collapse(events[i - 1].output), 0, 40);
    if (input && input === prev) return true;
  }
  return false;
}
function parse_call(head) {
  const m = match(rx('\\s*(\\S+)\\s*(\\{.*)?$'), head.trim());
  if (!m) return { tool: 'bash', command: E.norm_cmd(head) };
  const tool = m[1],
    body = m[2] || '';
  let command;
  try {
    const value = JSON.parse(body);
    command = value.command || E.norm_cmd(body);
  } catch {
    command = head.trim();
  }
  if (command.toLowerCase().startsWith(tool.toLowerCase()))
    command = command.slice(tool.length).trim();
  return { tool, command };
}
function segment(e, journal, prev) {
  const belief = str(e.belief || '').trim(),
    out = str(e.output || ''),
    err = str(e.error || '').trim(),
    et = str(e.event_type || ''),
    meta = e.meta || {},
    role = meta.role;
  let thought = belief || null,
    text = null,
    call = null,
    result = null;
  if (
    meta.source === 'agent-insight' &&
    (et !== 'agent.step' || role || meta.tool)
  ) {
    if (role === 'tool' || et === 'tool_result') result = { output: out };
    else if (meta.tool) {
      const at = out.indexOf('\n->'),
        command = at < 0 ? out : out.slice(0, at),
        returned = at < 0 ? '' : out.slice(at + 3);
      call = { tool: meta.tool, command: E.norm_cmd(command) };
      if (at >= 0 || err || e.status === 'failure')
        result = { output: returned.trim() };
    } else if (role === 'assistant') {
      text = out.trim() || null;
      if (text && belief.endsWith(text))
        thought = slice(belief, 0, len(belief) - len(text)).trim() || null;
    }
    if (result !== null) {
      if (err) result.error = err;
      if (meta.returncode != null) result.exit_code = meta.returncode;
    }
  } else if (et.startsWith('final') || (et === 'observation' && journal))
    text = out.trim() || null;
  else if (journal) {
    const at = out.indexOf('→');
    call = parse_call(at < 0 ? out : out.slice(0, at));
    result = { output: (err || (at < 0 ? '' : out.slice(at + 1))).trim() };
    const m = match(EXIT_HINT, out);
    if (m) result.exit_code = Number(m[1]);
  } else {
    let command = str(e.input || '').trim();
    if (!command) {
      const at = out.indexOf('\n-> ');
      command = at >= 0 ? out.slice(0, at) : out.split('\n')[0];
    }
    call = { tool: meta.tool || et, command: E.norm_cmd(command) };
    result = { output: out.trim() };
    if (err) result.error = err;
  }
  return {
    thought: thought || null,
    text,
    tool_call: call,
    tool_result: result,
  };
}
const error_of = (e) => e.status === 'failure' || !!str(e.error || '').trim();
const user_of = (e) =>
  new Set(['user', 'human', 'operator']).has(
    str(e.agent_name || '').toLowerCase()
  ) ||
  (e.meta || {}).role === 'user' ||
  e.event_type === 'user_input';
function signals_map(cands) {
  const reg = E.load_signals(),
    hidden = reg.view_hidden_ids(),
    markers = reg.marker_ids(),
    out = new Map();
  for (const c of cands) {
    const signals = c.rules.filter((r) => !hidden.has(r));
    for (const marker of markers) if (c[marker]) signals.push(marker);
    if (!out.has(c.step_index))
      out.set(c.step_index, {
        signals,
        lane: c.lane,
        strength: c.strength,
        rank: c.rank,
        cluster_steps: c.cluster_steps,
        quote: c.quote,
      });
  }
  return out;
}
function signal_location(e, rule, quote) {
  const out = str(e.output || ''),
    delimiter = out.includes('\n->') ? '\n->' : '→',
    at = out.indexOf(delimiter),
    command = at < 0 ? out : out.slice(0, at),
    result = at < 0 ? '' : out.slice(at + delimiter.length),
    meta = e.meta || {},
    isResult = e.event_type === 'tool_result' || meta.role === 'tool',
    isTool = !!(meta.tool || at >= 0 || isResult);
  if (
    [
      'command_not_found',
      'timeout_killed',
      'masked_failure',
      'harness_reject',
      'repeated_persistent_failure',
      'missing_expected_output',
    ].includes(rule)
  )
    return isTool ? 'result' : 'step';
  if (
    [
      'repeated_command',
      'completion_claim',
      'verification_target_mismatch',
      'stale_verification',
    ].includes(rule) ||
    rule.startsWith('claim_')
  ) {
    const cmd = E.tool_evidence(e)[1];
    if (
      isTool &&
      (rule === 'repeated_command' ||
        (quote && cmd.includes(quote) && !str(e.belief || '').includes(quote)))
    )
      return 'call';
  }
  if (user_of(e)) return 'step';
  const fields = isResult
    ? [
        ['result', out],
        ['result', e.error],
      ]
    : isTool
      ? [
          ['model', e.belief],
          ['call', e.input || command],
          ['result', result || e.error],
        ]
      : [
          ['model', e.belief || out],
          ['step', e.error],
        ];
  const normalize = (v) => C.casefold(collapse(v)),
    needle = normalize(quote),
    matches = fields
      .filter(([, text]) => needle && normalize(text).includes(needle))
      .map(([part]) => part);
  return matches.length === 1 ? matches[0] : null;
}
function parse_select(expr, byStep) {
  const steps = new Set();
  const has = (n) =>
    byStep instanceof Map ? byStep.has(n) : Object.hasOwn(byStep, n);
  for (let part of expr.split(',')) {
    part = part.trim();
    if (!part) continue;
    const at = part.indexOf('-');
    if (at >= 0) {
      const lo = C.integer(part.slice(0, at)),
        hi = C.integer(part.slice(at + 1));
      for (let n = lo; n <= hi; n++) if (has(n)) steps.add(n);
    } else {
      const n = C.integer(part);
      if (has(n)) steps.add(n);
    }
  }
  return [...steps].sort((a, b) => a - b);
}
const clip = (value, n) => slice(collapse(value), 0, n);
function build_view(
  traj,
  level = 1,
  mode = 'summary',
  sel = null,
  journal = null
) {
  const events = traj.events || [],
    byStep = new Map(events.map((e) => [e.step_index, e]));
  journal ??= is_journal(events);
  const raw = scan_rules(events, { goal: traj.goal || '' }),
    cands = scan_v1_candidates(events, raw),
    sigMap = signals_map(cands),
    hidden = E.load_signals().view_hidden_ids(),
    hitsByStep = new Map(),
    rawRules = new Set();
  for (const hit of raw)
    for (const rule of hit.rules)
      if (!hidden.has(rule)) {
        rawRules.add(rule);
        if (!hitsByStep.has(hit.step_index)) hitsByStep.set(hit.step_index, {});
        hitsByStep.get(hit.step_index)[rule] = signal_location(
          byStep.get(hit.step_index),
          rule,
          hit.quote
        );
      }
  function trimNode(node) {
    if (mode === 'summary') {
      const omitted = {};
      if (node.thought && len(node.thought) > 160) {
        omitted.thought = '+' + (len(node.thought) - 160) + ' chars';
        node.thought = clip(node.thought, 160);
      }
      const tr = node.tool_result?.output;
      if (tr && len(tr) > 160) {
        omitted['tool_result.output'] = '+' + (len(tr) - 160) + ' chars';
        node.tool_result.output = clip(tr, 160);
      }
      node.omitted = Object.keys(omitted).length ? omitted : null;
    }
    return node;
  }
  const steps = [];
  let autoFallback = false;
  for (const e of events) {
    const s = e.step_index,
      seg = segment(e, journal, byStep.get(s - 1)),
      sig = sigMap.get(s),
      signals = sig?.signals || [],
      hits = {
        ...Object.fromEntries(
          signals.filter((r) => !rawRules.has(r)).map((r) => [r, null])
        ),
        ...(hitsByStep.get(s) || {}),
      },
      error = error_of(e),
      masked = Object.hasOwn(hits, 'masked_failure');
    const keep =
      level === 0
        ? error || masked
        : level === 1
          ? error ||
            masked ||
            seg.text !== null ||
            user_of(e) ||
            signals.length ||
            Object.keys(hits).length
          : true;
    if ((sel && !(sel instanceof Set ? sel.has(s) : sel.includes(s))) || !keep)
      continue;
    steps.push(
      trimNode({
        step_index: s,
        event_id: e.event_id ?? null,
        event_type: e.event_type ?? null,
        agent: e.agent_name ?? null,
        level,
        error,
        signals,
        signal_locations: hits,
        ...seg,
        scan: sig
          ? {
              lane: sig.lane,
              strength: sig.strength,
              rank: sig.rank,
              cluster_steps: sig.cluster_steps,
              recovered: cands[sig.rank - 1].recovered ?? false,
            }
          : null,
        omitted: null,
      })
    );
  }
  if (level === 1 && !steps.length && events.length) {
    autoFallback = true;
    level = 2;
    for (const e of events) {
      const s = e.step_index;
      steps.push(
        trimNode({
          step_index: s,
          event_id: e.event_id ?? null,
          event_type: e.event_type ?? null,
          agent: e.agent_name ?? null,
          level: 2,
          error: error_of(e),
          signals: sigMap.get(s)?.signals || [],
          signal_locations: hitsByStep.get(s) || {},
          ...segment(e, journal, byStep.get(s - 1)),
          scan: null,
          omitted: null,
        })
      );
    }
  }
  return {
    trace: {
      trace_id: traj.trace_id ?? null,
      steps: events.length,
      agent: traj.metadata?.agent || (steps.length ? steps[0].agent : null),
      goal: traj.goal ?? null,
      view: {
        level,
        mode,
        shown: steps.length,
        requested_level: autoFallback ? 1 : level,
        auto_fallback: autoFallback,
        journal,
        level_def:
          level === 0
            ? 'L0 = tool-error nodes only'
            : level === 1
              ? 'L1 = L0 + model conclusion outputs + user/external inputs + signaled nodes'
              : 'L2 = all steps',
      },
      note: 'candidates: trajectory.js <traj> candidates | expand: trajectory.js <traj> node --index N --mode full',
    },
    steps,
  };
}
function render(view, emit = console.log) {
  const tr = view.trace,
    v = tr.view,
    full = v.mode === 'full',
    goal = full ? tr.goal || '' : clip(tr.goal || '', 60);
  emit(
    `trace: ${str(tr.trace_id)} | ${tr.steps} steps | agent: ${str(tr.agent)} | view: L${v.level} ${v.mode} (${v.shown} shown)`
  );
  emit('goal: ' + goal);
  emit('-'.repeat(74));
  for (const st of view.steps) {
    const flags = [];
    if (st.error) flags.push('ERR');
    if (st.signals.length)
      flags.push(
        'sig:' +
          st.signals.slice(0, 2).join('+') +
          (st.signals.length > 2 ? '…' : '')
      );
    const sc = st.scan,
      scString = sc
        ? `scan:${sc.lane} ${sc.strength.toFixed(2)} rank${sc.rank}`
        : 'scan:—';
    emit(
      `  #${String(st.step_index).padEnd(4)} L${st.level} [${flags.length ? flags.join('+') : '—'}] ${scString}`
    );
    if (st.thought)
      emit(
        '        thought: ' +
          st.thought +
          (st.omitted?.thought ? '  [' + st.omitted.thought + ']' : '')
      );
    if (st.text) emit('        text: ' + st.text);
    if (truth(st.tool_call)) {
      const cmd = st.tool_call.command || '';
      emit(
        '        call: ' +
          str(st.tool_call.tool) +
          ' ' +
          (full ? cmd : clip(cmd, 90))
      );
    }
    if (truth(st.tool_result)) {
      let body = st.tool_result.output || '';
      if (!full) body = clip(body, 110);
      const exit = st.tool_result.exit_code,
        om = st.omitted?.['tool_result.output'];
      emit(
        '        result: ' +
          body +
          (exit != null ? '  [exit=' + str(exit) + ']' : '') +
          (om ? '  [' + om + ']' : '')
      );
    }
    emit(
      `        ⟦ error=${st.error ? 'true' : 'false'} │ signals: ${st.signals.length ? st.signals.join(', ') : '—'} ⟧`
    );
  }
  emit('-'.repeat(74));
  emit(
    `${v.shown} nodes (L${v.level}). expand: trajectory.js <traj> node --index N --mode full | rank: trajectory.js candidates`
  );
  if (v.auto_fallback)
    emit(
      `[兜底] 请求 L${v.requested_level ?? 1} 为空 → 已自动降级 L${v.level}（${v.shown}/${tr.steps}）。`
    );
  else if (tr.steps && v.shown / tr.steps < 0.4)
    emit(
      `[警告] L${v.level} 只选出 ${v.shown}/${tr.steps} 个节点（${C.round((v.shown / tr.steps) * 100)}%）。漏显现点的代价远大于多看节点——先用 --level 2 过一遍再开始评估。`
    );
}
function main(argv = process.argv.slice(2)) {
  const [file, cmd, ...rest] = argv;
  if (
    !file ||
    !['nodes', 'select', 'range', 'node', 'candidates', 'stats'].includes(cmd)
  )
    fail(
      'usage: trajectory.js trajectory {nodes,select,range,node,candidates,stats}',
      2
    );
  const opts =
    cmd === 'nodes'
      ? {
          flags: ['--raw'],
          values: ['--level', '--mode', '--out'],
          defaults: { level: 1, mode: 'summary' },
          integers: ['level'],
          choices: { level: [0, 1, 2], mode: ['summary', 'full'] },
        }
      : cmd === 'select'
        ? {
            values: ['--mode'],
            positionals: ['expr'],
            defaults: { mode: 'summary' },
            choices: { mode: ['summary', 'full'] },
          }
        : cmd === 'range'
          ? {
              values: ['--from', '--to', '--mode'],
              required: ['from', 'to'],
              defaults: { mode: 'summary' },
              integers: ['from', 'to'],
              choices: { mode: ['summary', 'full'] },
            }
          : cmd === 'node'
            ? {
                values: ['--index', '--mode'],
                required: ['index'],
                defaults: { mode: 'full' },
                integers: ['index'],
                choices: { mode: ['summary', 'full'] },
              }
            : cmd === 'candidates'
              ? { values: ['--out'] }
              : {};
  const a = CLI.parse(rest, opts),
    traj = load(file),
    events = traj.events || [],
    byStep = new Map(events.map((e) => [e.step_index, e]));
  if (cmd === 'stats') {
    const total = events.length,
      view1 = build_view(traj),
      v1 = view1.steps,
      v0 = build_view(traj, 0).steps,
      signals = {};
    for (const st of v1)
      for (const s of st.signals) signals[s] = (signals[s] || 0) + 1;
    console.log(
      `total=${total}  L0(error)=${v0.length}  L1=${view1.trace.view.auto_fallback ? '0（[兜底] 已降级 L2）' : v1.length}  L2=${total}`
    );
    console.log(
      'signals: ' + (Object.keys(signals).length ? repr(signals) : '—')
    );
    for (const field of ['event_type', 'status']) {
      const tally = {};
      for (const e of events) {
        const key = str(e[field]);
        tally[key] = (tally[key] || 0) + 1;
      }
      console.log(
        field +
          ': ' +
          repr(
            Object.fromEntries(
              Object.entries(tally).sort(([a], [b]) => C.compare(a, b))
            )
          )
      );
    }
    return 0;
  }
  if (cmd === 'nodes') {
    const view = build_view(traj, a.level, a.mode);
    if (a.out) write(a.out, view);
    if (a.raw) console.log(json(view, 2));
    else render(view);
    return 0;
  }
  if (cmd === 'select' || cmd === 'range') {
    const expr = cmd === 'range' ? a.from + '-' + a.to : a.expr,
      sel = parse_select(expr, byStep);
    if (!sel.length) fail('表达式 ' + repr(expr) + ' 未命中任何 step');
    render(build_view(traj, 2, a.mode, new Set(sel)));
    return 0;
  }
  if (cmd === 'node') {
    if (!byStep.has(a.index)) fail('step_index=' + a.index + ' 不存在');
    console.log(
      json(build_view(traj, 2, a.mode, new Set([a.index])).steps[0], 2)
    );
    return 0;
  }
  const candidates = scan_v1_candidates(events, null, {
    goal: traj.goal || '',
  });
  if (a.out)
    write(a.out, {
      schema: 'candidates.v1',
      trace_id: traj.trace_id ?? null,
      generated_by: 'trajectory.js candidates',
      candidates,
    });
  for (const c of candidates) {
    console.log(
      `${c.lane === 'hard' ? '!' : '?'} ${c.candidate_id} [${c.lane}] step=${String(c.step_index).padStart(3)} str=${c.strength.toFixed(2)} ${c.rules.join('+')}` +
        (c.recovered ? ' recovered' : '')
    );
    console.log('    ' + slice(c.quote, 0, 140));
  }
  if (!candidates.length) {
    console.log('0 个候选：规则引擎未命中任何机械信号。');
    console.log(
      '  这是合法结果，不等于无故障——无信号轨迹的故障要靠 [S3.2] 四类强制扫描发现。'
    );
  }
  return 0;
}
module.exports = {
  load,
  scan_rules,
  scan_v1_candidates,
  is_journal,
  parse_call,
  segment,
  error_of,
  user_of,
  signals_map,
  signal_location,
  parse_select,
  clip,
  build_view,
  render,
  main,
};
if (require.main === module) C.main(main);

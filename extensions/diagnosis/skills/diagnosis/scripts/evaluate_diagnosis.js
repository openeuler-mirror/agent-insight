#!/usr/bin/env node
'use strict';
const C = require('./_common');
function load(file) {
  try {
    return C.read(file);
  } catch {
    return null;
  }
}
const hit = (pred, gold, k) => pred != null && Math.abs(pred - gold) <= k;
function eval_case(dir, spec) {
  let rep = load(C.path.join(dir, 'output.json'));
  rep ??= load(C.path.join(dir, 'with_skill/outputs/output.json'));
  if (rep == null) return null;
  const shift = Number(spec.step_base ?? 1) === 1 ? 1 : 0,
    entries = [];
  for (const item of rep)
    for (const fm of item.fm_list ?? []) {
      const d = fm.development,
        root = C.isObject(d)
          ? d.root_cause
          : d.find((p) => p.kind === 'root_cause');
      entries.push({
        manifestation: item.step_index ?? null,
        origin: root?.step_index ?? null,
        fm_type: fm.fm_type ?? null,
        confidence: fm.confidence ?? null,
        n_evidence: fm.evidence.length,
        silent: fm.silent ?? null,
      });
    }
  const matched = [],
    used = new Set();
  for (const f of spec.faults ?? []) {
    const m = f.manifestation_step - shift,
      o = f.origin_step == null ? null : f.origin_step - shift,
      ft = f.fm_type ?? null;
    let best = null;
    for (const [i, e] of entries.entries()) {
      if (used.has(i)) continue;
      const node = e.manifestation === m,
        mode = e.fm_type === ft,
        score = [node && mode, node, mode];
      if (best == null || C.compare(score, best[0]) > 0) best = [score, i, e];
    }
    if (best && best[0].some(Boolean)) {
      used.add(best[1]);
      const e = best[2];
      matched.push({
        gold_fm: ft,
        gold_m: m,
        gold_o: o,
        m_hit0: e.manifestation === m,
        m_hit1: Math.abs(e.manifestation - m) <= 1,
        o_hit0: o != null && hit(e.origin, o, 0),
        o_hit1: o != null && hit(e.origin, o, 1),
        o_hit3: o != null && hit(e.origin, o, 3),
        fm_exact: e.fm_type === ft,
        evidence: e.n_evidence >= 1,
        silent_agree: f.silent == null || e.silent === f.silent,
        confidence: e.confidence,
      });
    }
  }
  return {
    case: C.path.basename(dir),
    matched,
    unmatched_gold: (spec.faults ?? []).length - matched.length,
    extra_entries: Math.max(0, entries.length - matched.length),
  };
}
const KS = [0, 1];
function aggregate(all, records) {
  const rate = (k) =>
      all.length
        ? C.round(all.filter((m) => C.truth(m[k])).length / all.length, 3)
        : null,
    out = {
      cases: records.length,
      faults_gold:
        all.length + records.reduce((n, r) => n + (r.unmatched_gold ?? 0), 0),
      faults_matched: all.length,
      unmatched_gold_total: records.reduce(
        (n, r) => n + (r.unmatched_gold ?? 0),
        0
      ),
      extra_entries_total: records.reduce(
        (n, r) => n + (r.extra_entries ?? 0),
        0
      ),
    };
  for (const k of KS) out[`manifestation_hit@${k}`] = rate(`m_hit${k}`);
  for (const k of [0, 1, 3]) out[`origin_hit@${k}`] = rate(`o_hit${k}`);
  out.fm_exact = rate('fm_exact');
  out.evidence_coverage = rate('evidence');
  out.silent_agree = rate('silent_agree');
  return out;
}
function calibration(all) {
  const bins = new Map(),
    tier = { 高: 0.9, 中: 0.75, 低: 0.5 };
  for (const m of all) {
    const c = tier[m.confidence];
    if (c === undefined) throw new Error('Unknown confidence: ' + m.confidence);
    const b = Math.trunc(c * 10);
    if (!bins.has(b)) bins.set(b, []);
    bins.get(b).push({ ...m, confidence: c });
  }
  return [...bins.keys()]
    .sort((a, b) => a - b)
    .map((b) => {
      const v = bins.get(b);
      return {
        bin: `${(b / 10).toFixed(1)}-${((b + 1) / 10).toFixed(1)}`,
        n: v.length,
        mean_conf: C.round(
          v.reduce((n, x) => n + x.confidence, 0) / v.length,
          3
        ),
        accuracy: C.round(
          v.filter((x) => x.fm_exact && x.o_hit3).length / v.length,
          3
        ),
      };
    });
}
function main(argv = process.argv.slice(2)) {
  const a = require('./_cli').parse(argv, {
      values: ['--cases-root', '--labels', '--out'],
      required: ['cases_root', 'labels'],
      defaults: { out: 'evaluate_diagnosis.json' },
    }),
    labels = C.read(a.labels),
    records = [],
    all = [];
  for (const [id, spec] of Object.entries(labels)) {
    const r = eval_case(C.path.join(a.cases_root, id), spec);
    if (r == null) {
      console.log(`skip ${id}: 找不到 output.json`);
      continue;
    }
    records.push(r);
    all.push(...r.matched);
  }
  const result = {
    schema: 'eval_diagnosis.v1',
    aggregate: aggregate(all, records),
    calibration: calibration(all),
    cases: records,
  };
  C.fs.mkdirSync(C.path.dirname(a.out), { recursive: true });
  C.write(a.out, result);
  const v = result.aggregate;
  console.log(
    `cases=${v.cases}  gold_faults=${v.faults_gold}  matched=${v.faults_matched}  unmatched_gold=${v.unmatched_gold_total}  extra_entries=${v.extra_entries_total}`
  );
  const s = C.str;
  console.log(
    `  manifestation@0=${s(v['manifestation_hit@0'])} @1=${s(v['manifestation_hit@1'])}`
  );
  console.log(
    `  origin @0=${s(v['origin_hit@0'])} @1=${s(v['origin_hit@1'])} @3=${s(v['origin_hit@3'])}`
  );
  console.log(
    `  fm_exact=${s(v.fm_exact)}  evidence=${s(v.evidence_coverage)}  silent_agree=${s(v.silent_agree)}`
  );
  console.log('written: ' + a.out);
  return 0;
}
module.exports = { load, hit, eval_case, aggregate, KS, calibration, main };
if (require.main === module) C.main(main);

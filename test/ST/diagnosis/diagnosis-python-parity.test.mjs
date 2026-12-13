import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const scripts = path.join(
  root,
  'extensions/diagnosis/skills/diagnosis/scripts'
);
const require = createRequire(import.meta.url),
  C = require(path.join(scripts, '_common.js'));
const python = process.env.DIAGNOSIS_PARITY_PYTHON || 'python3';
const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'diagnosis-parity-'));
process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
function normalize(v) {
  if (typeof v === 'string')
    return v
      .replace(
        /\b(trajectory|fault_modes|fault_mode_registry|signal_engine|validate_fault_modes|verify_output|diagnosis_stage|evaluate_diagnosis|trace_bundle_to_trajectory)\.py\b/g,
        '$1.js'
      )
      .replaceAll('signals/*.py', 'signals/*.js')
      .replaceAll('python3 scripts/', 'node scripts/')
      .replace(/(信号插件 [a-z_]+)\.py/g, '$1.js')
      .replace(/(\[(?:[^\]\n]*\/)?[a-z_]+)\.py\]/g, '$1.js]');
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, normalize(x)])
    );
  return v;
}
const metrics = { functionCases: 0, cliPairs: 0, stagePairs: 0 };
process.on('exit', () => {
  if (process.env.DIAGNOSIS_PARITY_REPORT)
    fs.writeFileSync(
      process.env.DIAGNOSIS_PARITY_REPORT,
      JSON.stringify(metrics, null, 2) + '\n'
    );
});
function oracle(cases) {
  metrics.functionCases += cases.length;
  const r = spawnSync(
    python,
    [path.join(root, 'test/support/diagnosis/python-oracle.py')],
    {
      input: JSON.stringify(cases),
      encoding: 'utf8',
      env,
      maxBuffer: 128 * 1024 ** 2,
    }
  );
  assert.equal(r.status, 0, r.stderr);
  return normalize(JSON.parse(r.stdout));
}
function native(c) {
  const m = require(path.join(scripts, c.module + '.js'));
  let stdout = '';
  const log = console.log;
  console.log = (...v) => (stdout += v.join(' ') + '\n');
  try {
    let result = m[c.function](...(c.args ?? []));
    if (result && typeof result.next === 'function') result = [...result];
    if (result instanceof Set) result = [...result].sort();
    if (c.registry)
      result = {
        vocab: result.vocab(),
        errors: result.errors,
        order: result.order,
        post_order: result.post_order,
        routable: result.routable_ids(),
        non_routable: result.non_routable_ids(),
      };
    return {
      result: result === undefined ? null : JSON.parse(JSON.stringify(result)),
      stdout,
    };
  } catch (e) {
    return { error: e.message, exit: e.exitCode ?? 1, stdout };
  } finally {
    console.log = log;
  }
}
function compare(cases) {
  const expected = oracle(cases);
  for (const [i, c] of cases.entries())
    assert.deepEqual(
      normalize(native(c)),
      expected[i],
      `case ${i}: ${c.module}.${c.function}`
    );
}
function command(lang, script, args, cwd = scratch) {
  if (lang === 'js') metrics.cliPairs++;
  return spawnSync(
    lang === 'py' ? python : process.execPath,
    [path.join(scripts, script + '.' + (lang === 'py' ? 'py' : 'js')), ...args],
    { cwd, encoding: 'utf8', env, maxBuffer: 16 * 1024 ** 2 }
  );
}
const bundle = JSON.parse(
  fs.readFileSync(
    path.join(root, 'test/support/diagnosis/bench-rebuilt.trace-bundle.json'),
    'utf8'
  )
);
const convert = require(
  path.join(scripts, 'trace_bundle_to_trajectory.js')
).convert;
const bundles = [bundle];
for (let seed = 0; seed < 32; seed++) {
  const interactions = [];
  const states = [
    'success',
    'failed',
    'timeout',
    'unknown',
    null,
    {
      status: 'error',
      input: { command: 'pwd' },
      output: { exitCode: 1 },
      error: 'broken',
    },
  ];
  interactions.push(
    { role: 'user', content: 'Write /app/out.py 😀' },
    { role: 'system', content: 'system policy' }
  );
  for (let i = 0; i < 12; i++) {
    const state = states[(i + seed) % states.length],
      role = ['assistant', 'tool', 'human', 'developer', 'subagent', 'trace'][
        (seed + i) % 6
      ],
      content = [
        'ok',
        'All tests pass',
        '任务已完成',
        'FAILED test',
        'bash: missing: command not found',
        { stdout: '', stderr: 'error', exit_code: 1 },
        [
          { type: 'thinking', text: 'reason' },
          { type: 'text', text: 'answer' },
        ],
      ][(seed * 3 + i) % 7];
    interactions.push({
      role,
      content,
      timestamp: 1700000000 + i,
      name: 'bash',
      spanId: 's' + i,
      tool_call_id: role === 'tool' ? 'c' + i : null,
      status: state,
      requestMessages:
        i % 4 === 0
          ? [
              { role: 'user', content: 'request goal' },
              {
                role: 'tool',
                tool_call_id: 'return' + i,
                content: 'request return',
              },
            ]
          : [],
      ...(role === 'assistant'
        ? {
            tool_calls: [
              {
                id: 'c' + i,
                function: {
                  name: 'bash',
                  arguments:
                    i % 2
                      ? { z: 'value', a: 42 }
                      : { command: 'pytest /app/out.py' },
                },
                state,
                output: i % 3 ? content : null,
              },
            ],
          }
        : {}),
    });
  }
  bundles.push({
    format: 'agent-insight.trace-bundle',
    version: 1,
    rootExecutionId: 'root',
    executions: [
      {
        execution: { id: 'root', framework: 'langfuse', agentName: 'agent' },
        session: {
          interactions,
          langfuseTraceNodes: [
            {
              spanId: 'extra',
              kind: 'llm',
              input: { messages: [{ role: 'user', content: 'span goal' }] },
              output: { text: 'span output' },
              startedAt: '2026-01-02T12:00:00Z',
            },
            {
              spanId: 's1',
              kind: 'tool',
              toolCallId: 'c1',
              name: 'bash',
              status: 'error',
              input: { command: 'pytest' },
              output: { exit_code: 1, stderr: 'broken' },
              statusMessage: 'failure',
            },
          ],
        },
      },
      {
        execution: { id: 'child', isSubagent: true, subagentName: 'child' },
        session: {
          interactions: [{ role: 'assistant', content: 'subagent report' }],
        },
      },
    ],
  });
}
const traces = bundles.map((b) => convert(b));
test('all 27 original Python sources retain their pre-migration SHA256', () => {
  const baseline = JSON.parse(
    fs.readFileSync(
      path.join(root, 'test/support/diagnosis/python-baseline.json')
    )
  );
  const entries = Array.isArray(baseline) ? baseline : Object.entries(baseline);
  assert.equal(entries.length, 27);
  for (const [file, hash] of entries) {
    const abs = path.isAbsolute(file) ? file : path.join(root, file);
    assert.equal(
      crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex'),
      hash,
      file
    );
  }
});
test('bundle conversion matches on captured data, spans, subagents, structured errors and truncation', () => {
  const cases = [];
  for (const b of bundles)
    for (const options of [
      ['', false, 0],
      ['override', true, 6],
      ['', true, -1],
    ])
      cases.push({
        module: 'trace_bundle_to_trajectory',
        function: 'convert',
        args: [b, ...options],
      });
  compare(cases);
});
test('raw signals, ranked candidates and all trajectory views/renderings match', () => {
  const cases = [];
  for (const t of traces) {
    for (const fn of ['scan_rules', 'scan_v1_candidates'])
      cases.push({
        module: 'trajectory',
        function: fn,
        args: [t.events],
        kwargs: { goal: t.goal },
      });
    for (const level of [0, 1, 2])
      for (const mode of ['summary', 'full']) {
        const view = require(path.join(scripts, 'trajectory.js')).build_view(
          t,
          level,
          mode
        );
        cases.push(
          {
            module: 'trajectory',
            function: 'build_view',
            args: [t, level, mode],
          },
          { module: 'trajectory', function: 'render', args: [view] }
        );
      }
  }
  // Goal is a keyword-only Python argument; supply its equivalent explicitly in JS.
  const expected = oracle(cases),
    T = require(path.join(scripts, 'trajectory.js'));
  for (const [i, c] of cases.entries()) {
    const actual =
      c.function === 'scan_rules'
        ? {
            result: T.scan_rules(c.args[0], { goal: c.kwargs.goal }),
            stdout: '',
          }
        : c.function === 'scan_v1_candidates'
          ? {
              result: T.scan_v1_candidates(c.args[0], null, {
                goal: c.kwargs.goal,
              }),
              stdout: '',
            }
          : native(c);
    assert.deepEqual(actual, expected[i], `${i} ${c.function}`);
  }
});
test('all 33 TOML modes, rendering, routing, vocabulary and malformed timelines match', () => {
  const R = require(path.join(scripts, 'fault_mode_registry.js')),
    cases = [
      { module: 'fault_mode_registry', function: 'load_patterns' },
      { module: 'fault_mode_registry', function: 'routing' },
      { module: 'fault_mode_registry', function: 'lint' },
      { module: 'signal_engine', function: 'load_signals', registry: true },
    ];
  for (const p of Object.values(R.load_patterns()))
    for (const fn of [
      'render',
      'timeline_order',
      'timeline_nodes',
      'allows_unlocated_root',
    ])
      cases.push({ module: 'fault_mode_registry', function: fn, args: [p] });
  for (const signal of Object.keys(R.signal_vocab()))
    cases.push({
      module: 'fault_mode_registry',
      function: 'lookup',
      args: [null, 'sig:' + signal],
    });
  for (const t of [
    null,
    [],
    {},
    { extra: true },
    { nodes: {} },
    { nodes: [{}] },
    { nodes: [{ id: 'root_cause' }] },
    {
      nodes: [
        {
          id: 'custom1',
          category: 'x',
          description: 'y',
          required: 'yes',
          label: '',
        },
      ],
      order: ['manifestation', 'root_cause', 'custom1'],
    },
    { order: ['manifestation', 'root_cause'] },
    { order: ['root_cause', 'progression', 'manifestation'] },
    { order: ['root_cause', 'manifestation', 'unknown'] },
  ])
    cases.push({
      module: 'fault_mode_registry',
      function: 'timeline_definition_errors',
      args: [t],
    });
  compare(cases);
});
const sample = {
  trace_id: 'parity',
  goal: 'Write /app/out.py',
  events: Array.from({ length: 5 }, (_, i) => ({
    event_id: 'e' + i,
    step_index: i,
    agent_name: 'agent',
    event_type: 'tool_result',
    input: 'pytest /app/out.py',
    belief: i === 0 ? 'we should fix it' : null,
    output: i === 4 ? 'FAILED boundary' : 'source evidence ' + i,
    error: i === 4 ? 'failure' : null,
    status: i === 4 ? 'failure' : 'success',
    meta: {
      role: 'tool',
      tool: 'bash',
      source_refs: [{ executionId: 'root' }],
    },
  })),
};
const byId = Object.fromEntries(sample.events.map((e) => [e.event_id, e])),
  byStep = Object.fromEntries(sample.events.map((e) => [e.step_index, e]));
const point = (i) => ({
  step_index: i,
  event_id: 'e' + i,
  note: 'Anchored original event.',
});
const finding = {
  fm_type: 'exec.logic_error',
  name: '错误实现',
  summary: ['Boundary implementation fails.', 'The run shows the failure.'],
  level: '高',
  confidence: '高',
  lifecycle: 'active',
  silent: false,
  development: {
    manifestation: point(4),
    trigger: point(1),
    direct_cause: point(2),
    root_cause: point(0),
  },
  evidence: [
    { event_id: 'e1', quote: 'source evidence 1', explanation: 'Trigger.' },
    {
      event_id: 'e2',
      quote: 'source evidence 2',
      explanation: 'Direct cause.',
    },
    { event_id: 'e4', quote: 'FAILED boundary', explanation: 'Observed.' },
  ],
  fix: {
    actions: [{ dimension: 'skill', action: 'Fix the boundary.' }],
    verification: 'Run the boundary test.',
  },
  impacts: [
    {
      kind: 'observed',
      summary: 'Tests failed.',
      evidence: [{ event_id: 'e4', quote: 'FAILED boundary' }],
    },
  ],
};
const report = [{ step_index: 4, event_id: 'e4', fm_list: [finding] }];
const reviewed = [
  {
    candidate_id: '4:exec.logic_error',
    step_index: 4,
    fm_id: 'exec.logic_error',
    note: 'Failure evidence',
    level: '高',
    confirmed: true,
    disposition: { status: 'reported' },
  },
];
const early = [
  {
    candidate_id: '1:exec.logic_error',
    step_index: 1,
    fm_id: 'exec.logic_error',
    note: 'No fault',
    level: '初筛排除',
    confirmed: false,
    reason: 'Verified original',
    disposition: { status: 'excluded', reason: 'Verified original' },
    exclusion_evidence: [{ event_id: 'e1', quote: 'source evidence 1' }],
  },
];
const clone = (v) => JSON.parse(JSON.stringify(v));
test('report validators match for valid and adversarial causal roles, quotes, impacts, fixes and candidate dispositions', () => {
  const V = require(path.join(scripts, 'verify_output.js')),
    R = require(path.join(scripts, 'fault_mode_registry.js')),
    pattern = R.load_patterns()['exec.logic_error'],
    cases = [];
  for (const d of [
    finding.development,
    null,
    [],
    {},
    { manifestation: point(4), root_cause: null },
    { ...finding.development, root_cause: point(4) },
    { ...finding.development, trigger: point(4) },
    { ...finding.development, manifestation: point(3) },
    {
      ...finding.development,
      additional_points: [{ kind: 'progression', ...point(1) }],
    },
    {
      ...finding.development,
      additional_points: [{ kind: 'unknown', ...point(1) }],
    },
    {
      ...finding.development,
      additional_points: [
        { kind: 'progression', ...point(3) },
        { kind: 'progression', ...point(2) },
      ],
    },
  ])
    for (const p of [
      pattern,
      { category: 'external' },
      {
        timeline: {
          nodes: [
            {
              id: 'checkpoint',
              category: 'x',
              description: 'Required',
              required: true,
            },
          ],
          order: ['root_cause', 'checkpoint', 'manifestation'],
        },
      },
    ])
      cases.push({
        module: 'verify_output',
        function: 'check_development',
        args: [d, p, 4, byStep],
      });
  for (const refs of [
    finding.evidence,
    [],
    null,
    [{ event_id: 'e4', quote: 'invented', explanation: 'false' }],
    [{ event_id: 'unknown', quote: 'FAILED', explanation: 'x' }],
    [{ event_id: 'e4', quote: ' FAILED  boundary ', explanation: 'x' }],
    [{ event_id: 'e4', quote: 'FAILED', explanation: '' }],
    [{ event_id: 'e4', quote: 'FAILED', explanation: 'x', extra: 1 }],
  ])
    cases.push({
      module: 'verify_output',
      function: 'valid_quotes',
      args: [refs, byId, null, true],
    });
  for (const impact of [
    finding.impacts,
    [],
    null,
    [
      {
        kind: 'risk',
        summary: 'Risk',
        evidence: [{ event_id: 'e0', quote: 'source evidence 0' }],
      },
    ],
    [{ kind: 'other', summary: 'x', evidence: [] }],
    [
      {
        kind: 'risk',
        summary: 'x',
        evidence: [{ event_id: 'e4', quote: 'false' }],
      },
    ],
  ])
    cases.push({
      module: 'verify_output',
      function: 'check_impacts',
      args: [impact, 2, byId],
    });
  for (const fix of [
    finding.fix,
    null,
    {},
    { actions: [], verification: '' },
    { actions: [{ dimension: 'unknown', action: 'x' }], verification: 'v' },
    { actions: [{ dimension: 'skill', action: '' }], verification: 'v' },
  ])
    cases.push({ module: 'verify_output', function: 'check_fix', args: [fix] });
  for (const d of [
    finding.development,
    { manifestation: point(4), root_cause: null },
  ])
    for (const evidence of [
      finding.evidence,
      [{ event_id: 'e0', quote: 'we should fix it', explanation: 'x' }],
    ])
      cases.push({
        module: 'verify_output',
        function: 'check_development_evidence',
        args: [d, evidence, byId],
      });
  const variants = [
    reviewed,
    early,
    [],
    [{}],
    [null],
    [{ ...reviewed[0], step_index: true }],
    [{ ...reviewed[0], confirmed: null }],
    [{ ...reviewed[0], confirmed: false, reason: '' }],
    [
      {
        ...reviewed[0],
        disposition: { status: 'excluded', reason: 'excluded' },
      },
    ],
    [{ ...reviewed[0], disposition: { status: 'repaired', reason: 'fixed' } }],
    [
      reviewed[0],
      {
        ...reviewed[0],
        candidate_id: 'duplicate',
        disposition: {
          status: 'duplicate',
          reason: 'Same',
          related_candidate_id: reviewed[0].candidate_id,
        },
      },
    ],
    [
      {
        ...reviewed[0],
        disposition: {
          status: 'duplicate',
          reason: 'Same',
          related_candidate_id: 'missing',
        },
      },
    ],
    [
      {
        ...early[0],
        exclusion_evidence: [{ event_id: 'e1', quote: 'fabricated' }],
      },
    ],
    [{ ...early[0], disposition: { status: 'excluded', reason: 'different' } }],
  ];
  for (const [i, cs] of variants.entries()) {
    const file = path.join(scratch, `candidates-${i}.json`);
    fs.writeFileSync(file, JSON.stringify(cs));
    for (const out of [[], report])
      for (const strict of [false, true])
        cases.push({
          module: 'verify_output',
          function: 'check_candidates',
          args: [file, out, strict, byId],
        });
  }
  compare(cases);
  assert.deepEqual(
    V.check_candidates(
      path.join(scratch, 'candidates-0.json'),
      report,
      true,
      byId
    ),
    [true, '1 条候选，1 条确认']
  );
});
test('report CLI produces identical checks and exit codes for every protocol field mutation', () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'verify-')),
    write = (f, v) => fs.writeFileSync(path.join(dir, f), JSON.stringify(v));
  write('trajectory.json', sample);
  write('candidates.json', reviewed);
  write(
    'nodes.json',
    require(path.join(scripts, 'trajectory.js')).build_view(sample, 2)
  );
  const variants = [
    report,
    [],
    {},
    [null],
    [{ ...report[0], event_id: 'false' }],
    [...report, report[0]],
    [{ ...report[0], fm_list: [] }],
  ];
  for (const key of Object.keys(finding))
    for (const value of [null, '', [], {}, true]) {
      const v = clone(report);
      v[0].fm_list[0][key] = value;
      variants.push(v);
    }
  for (const key of Object.keys(finding)) {
    const v = clone(report);
    delete v[0].fm_list[0][key];
    variants.push(v);
  }
  for (const out of variants) {
    write('output.json', out);
    const args = [
        '--trajectory',
        'trajectory.json',
        '--output',
        'output.json',
        '--nodes',
        'nodes.json',
        '--candidates',
        'candidates.json',
        '--require-disposition',
      ],
      py = command('py', 'verify_output', args, dir),
      js = command('js', 'verify_output', args, dir);
    assert.equal(js.status, py.status, JSON.stringify(out));
    assert.equal(
      normalize(js.stdout),
      normalize(py.stdout),
      JSON.stringify(out)
    );
  }
});
test('mode and trajectory CLI success, filters and structured outputs match', () => {
  const traj = path.join(scratch, 'cli-trajectory.json');
  fs.writeFileSync(traj, JSON.stringify(sample));
  const cases = [
    ['fault_modes', ['list']],
    ['fault_modes', ['list', '--json']],
    ['fault_modes', ['brief']],
    ['fault_modes', ['brief', '--cat', 'internal', '--sub', 'judge']],
    ['fault_modes', ['routing']],
    ['fault_modes', ['routing', '--signal', 'completion_claim']],
    ['fault_modes', ['routing', '--signal', 'recovered']],
    ['fault_modes', ['routing', '--signal', 'unknown']],
    ['fault_modes', ['signals', '--doc']],
    ['fault_modes', ['signals', '--json']],
    ['fault_modes', ['check', '--all-warnings']],
    ['fault_modes', ['show', 'missing']],
    ['fault_modes', ['show', 'exec.logic_error', '--json']],
    ['fault_modes', ['show', 'exec.logic_error']],
    ['validate_fault_modes', []],
    ['trajectory', [traj, 'stats']],
    ['trajectory', [traj, 'nodes', '--level', '2']],
    ['trajectory', [traj, 'node', '--index', '2']],
    ['trajectory', [traj, 'range', '--from', '1', '--to', '3']],
    ['trajectory', [traj, 'select', '0,2-4']],
    ['trajectory', [traj, 'candidates']],
  ];
  for (const [script, args] of cases) {
    const py = command('py', script, args),
      js = command('js', script, args);
    assert.equal(js.status, py.status, `${script} ${args}`);
    const parse = (s) => {
      try {
        return normalize(JSON.parse(s));
      } catch {
        return normalize(s);
      }
    };
    assert.deepEqual(parse(js.stdout), parse(py.stdout), `${script} ${args}`);
    assert.equal(
      normalize(js.stderr),
      normalize(py.stderr),
      `${script} ${args}`
    );
  }
});
test('immutable stage artifacts and accepted/rejected transitions match, including a Python-free JS runtime', () => {
  for (const mode of ['finding', 'empty', 'early']) {
    const dirs = Object.fromEntries(
      ['py', 'js'].map((l) => [
        l,
        fs.mkdtempSync(path.join(scratch, l + '-stage-')),
      ])
    );
    const b = {
      format: 'agent-insight.trace-bundle',
      version: 1,
      rootExecutionId: 'root',
      executions: [
        {
          execution: { id: 'root' },
          session: {
            interactions: sample.events.map((e) => ({
              role: 'tool',
              name: 'bash',
              content: e.output,
              error: e.error,
              status: e.status,
              arguments: e.input,
            })),
          },
        },
      ],
    };
    const t = convert(b),
      out = clone(report),
      cs = clone(reviewed),
      excluded = clone(early);
    for (const group of out) {
      group.event_id = t.events[group.step_index].event_id;
      for (const f of group.fm_list) {
        for (const p of Object.values(f.development))
          p.event_id = t.events[p.step_index].event_id;
        for (const refs of [f.evidence, ...f.impacts.map((i) => i.evidence)])
          for (const ref of refs)
            ref.event_id = t.events[Number(ref.event_id.slice(1))].event_id;
      }
    }
    for (const c of excluded)
      for (const ref of c.exclusion_evidence)
        ref.event_id = t.events[Number(ref.event_id.slice(1))].event_id;
    const write = (file, value) => {
      for (const dir of Object.values(dirs))
        fs.writeFileSync(path.join(dir, file), JSON.stringify(value));
    };
    const step = (name, extra = []) => {
      metrics.stagePairs++;
      const args = [name, ...extra],
        py = command('py', 'diagnosis_stage', args, dirs.py);
      const js = spawnSync(
        process.execPath,
        [path.join(scripts, 'diagnosis_stage.js'), ...args],
        {
          cwd: dirs.js,
          encoding: 'utf8',
          env: { ...env, PATH: '/no-python-or-shell' },
          maxBuffer: 16 * 1024 ** 2,
        }
      );
      assert.equal(js.status, py.status, mode + ' ' + name);
      assert.equal(
        normalize(js.stdout),
        normalize(py.stdout),
        mode + ' ' + name
      );
      assert.equal(
        normalize(js.stderr),
        normalize(py.stderr),
        mode + ' ' + name
      );
      return js.status;
    };
    write('bundle.json', b);
    assert.equal(step('prepare'), 0);
    assert.equal(step('prepare'), 0);
    assert.equal(step('profile', ['--prepare-views']), 0);
    const initial =
      mode === 'empty'
        ? []
        : mode === 'early'
          ? excluded
          : cs.map(({ confirmed, disposition, ...rest }) => rest);
    write('candidates.json', initial);
    assert.equal(step('scan', ['--require-disposition']), 0);
    if (mode === 'finding') {
      write('candidates.json', cs);
      write('output.json', out);
      assert.equal(step('review', ['--require-disposition']), 0);
    }
    assert.equal(step('verify', ['--require-disposition']), 0);
    for (const file of fs.readdirSync(dirs.py)) {
      const a = fs.readFileSync(path.join(dirs.py, file), 'utf8'),
        b = fs.readFileSync(path.join(dirs.js, file), 'utf8');
      if (file.endsWith('.json'))
        assert.deepEqual(
          normalize(JSON.parse(b)),
          normalize(JSON.parse(a)),
          mode + ' ' + file
        );
      else assert.equal(normalize(b), normalize(a), mode + ' ' + file);
    }
    if (mode === 'finding') {
      const changed = clone(cs);
      changed[0].step_index = 2;
      write('candidates.json', changed);
      assert.equal(step('review', ['--require-disposition']), 1);
      write('candidates.json', cs);
      const forged = clone(b);
      forged.executions[0].session.interactions[0].content = 'forged';
      write('bundle.json', forged);
      assert.equal(step('prepare'), 1);
      assert.equal(step('verify', ['--require-disposition']), 1);
    }
    // Both implementations reject a symlink instead of consuming a substituted input.
    for (const dir of Object.values(dirs)) {
      fs.renameSync(
        path.join(dir, 'trajectory.json'),
        path.join(dir, 'original.json')
      );
      fs.symlinkSync('original.json', path.join(dir, 'trajectory.json'));
    }
    assert.equal(step('profile'), 1);
  }
});
test('evaluation matching, missing cases, legacy causal arrays, metrics and calibration match', () => {
  const rootDir = path.join(scratch, 'eval');
  fs.mkdirSync(rootDir);
  const labels = {},
    cases = [];
  for (let i = 0; i < 24; i++) {
    const name = 'case-' + i,
      dir = path.join(rootDir, name);
    fs.mkdirSync(dir);
    const out = clone(report);
    out[0].fm_list[0].confidence = ['高', '中', '低'][i % 3];
    if (i % 2)
      out[0].fm_list[0].development = [{ kind: 'root_cause', ...point(i % 5) }];
    if (i % 4 === 0) out.push(clone(out[0]));
    if (i % 7 === 0) out[0].fm_list[0].evidence = [];
    fs.writeFileSync(path.join(dir, 'output.json'), JSON.stringify(out));
    labels[name] = {
      step_base: i % 2,
      faults: [
        {
          manifestation_step: 4 + (i % 3),
          origin_step: i % 6 === 0 ? null : 1,
          fm_type: i % 5 === 0 ? 'custom.other' : 'exec.logic_error',
          silent: i % 2 === 0,
        },
      ],
    };
    cases.push({
      module: 'evaluate_diagnosis',
      function: 'eval_case',
      args: [dir, labels[name]],
      paths: [0],
    });
  }
  compare(cases);
  const E = require(path.join(scripts, 'evaluate_diagnosis.js')),
    records = cases.map((c) => E.eval_case(...c.args)),
    all = records.flatMap((r) => r.matched);
  compare([
    {
      module: 'evaluate_diagnosis',
      function: 'aggregate',
      args: [all, records],
    },
    { module: 'evaluate_diagnosis', function: 'calibration', args: [all] },
  ]);
  labels.missing = { faults: [] };
  const label = path.join(scratch, 'labels.json');
  fs.writeFileSync(label, JSON.stringify(labels));
  for (const lang of ['py', 'js']) {
    const r = command(lang, 'evaluate_diagnosis', [
      '--cases-root',
      rootDir,
      '--labels',
      label,
      '--out',
      path.join(scratch, lang + '-eval.json'),
    ]);
    assert.equal(r.status, 0, r.stderr);
  }
  assert.deepEqual(
    C.read(path.join(scratch, 'js-eval.json')),
    C.read(path.join(scratch, 'py-eval.json'))
  );
});
test('quotation feedback matches and remains read-only', () => {
  const dir = path.join(scratch, 'feedback');
  fs.mkdirSync(dir);
  fs.cpSync(scripts, path.join(dir, 'scripts'), { recursive: true });
  fs.cpSync(path.join(scripts, '../assets'), path.join(dir, 'assets'), {
    recursive: true,
  });
  const out = clone(report);
  out[0].fm_list[0].evidence.push(
    { event_id: 'e0', quote: 'invented', explanation: 'x' },
    { event_id: 'e4', quote: 'FAILED', explanation: '' }
  );
  out[0].fm_list[0].impacts[0].evidence.push({
    event_id: 'missing',
    quote: 'false',
  });
  fs.writeFileSync(path.join(dir, 'output.json'), JSON.stringify(out));
  fs.writeFileSync(path.join(dir, 'trajectory.json'), JSON.stringify(sample));
  const before = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(dir, 'output.json')))
      .digest('hex'),
    base = path.join(
      root,
      'extensions/diagnosis/analyzers/diagnosis/platform-feedback'
    );
  const py = spawnSync(python, [base + '.py', dir], { encoding: 'utf8', env });
  const js = spawnSync(process.execPath, [base + '.js', dir], {
    encoding: 'utf8',
    env: { ...env, PATH: '/no-python' },
  });
  assert.equal(js.status, 0, js.stderr);
  assert.equal(py.status, 0, py.stderr);
  assert.deepEqual(JSON.parse(js.stdout), JSON.parse(py.stdout));
  assert.equal(JSON.parse(js.stdout).invalid_source_fields.length, 3);
  assert.equal(
    crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(dir, 'output.json')))
      .digest('hex'),
    before
  );
});
test('dynamic JS signal registration preserves invalid specs, dependencies and cycle rejection', () => {
  const S = require(path.join(scripts, 'signal_engine.js')),
    cases = [],
    dirs = [];
  const specs = [
    {
      id: 'added',
      name: '新增',
      kind: 'event',
      source: 'risk_sweep',
      strength: 0.5,
    },
    {
      id: 'added',
      name: '新增',
      kind: 'bad',
      source: 'risk_sweep',
      strength: 0.5,
    },
    {
      id: 'wrong',
      name: '新增',
      kind: 'event',
      source: 'risk_sweep',
      strength: 0.5,
    },
    {
      id: 'added',
      name: '',
      kind: 'event',
      source: 'risk_sweep',
      strength: 0.5,
    },
    {
      id: 'added',
      name: '新增',
      kind: 'event',
      source: 'risk_sweep',
      strength: 0.5,
      requires: ['missing'],
    },
    {
      id: 'added',
      name: '新增',
      kind: 'event',
      source: 'risk_sweep',
      strength: 0.5,
      requires: ['added'],
    },
    { id: 'added', name: '新增', kind: 'post_merge', marker: true },
    {
      id: 'added',
      name: '新增',
      kind: 'event',
      source: 'risk_sweep',
      strength: 0,
    },
    {
      id: 'added',
      name: '新增',
      kind: 'event',
      source: 'risk_sweep',
      strength: 0.5,
      extra: true,
    },
  ];
  for (const spec of specs) {
    const dir = fs.mkdtempSync(path.join(scratch, 'signals-'));
    dirs.push(dir);
    fs.writeFileSync(
      path.join(dir, 'added.py'),
      'SPEC = ' +
        JSON.stringify(spec).replaceAll(':true', ':True') +
        '\ndef detect(e, ctx):\n    yield ctx.hit(e)\n'
    );
    fs.writeFileSync(
      path.join(dir, 'added.js'),
      'module.exports={SPEC:' +
        JSON.stringify(spec) +
        ',detect:function*(e,ctx){yield ctx.hit(e)}};'
    );
    cases.push({
      module: 'signal_engine',
      function: 'load_signals',
      args: [dir],
      paths: [0],
      registry: true,
    });
  }
  compare(cases);
  const good = dirs[0];
  assert.deepEqual(
    S.scan(sample.events, S.load_signals(good)).map((h) => h.step_index),
    [0, 1, 2, 3, 4]
  );
  fs.unlinkSync(path.join(good, 'added.js'));
  assert.deepEqual(S.load_signals(good).vocab(), {});
  const cycle = fs.mkdtempSync(path.join(scratch, 'cycle-'));
  for (const id of ['one', 'two']) {
    const spec = {
      id,
      name: '循环',
      kind: 'context',
      source: 'risk_sweep',
      strength: 0.5,
      requires: [id === 'one' ? 'two' : 'one'],
    };
    fs.writeFileSync(
      path.join(cycle, id + '.py'),
      'SPEC = ' +
        JSON.stringify(spec) +
        '\ndef detect(e, ctx):\n    return iter(())\n'
    );
    fs.writeFileSync(
      path.join(cycle, id + '.js'),
      'module.exports={SPEC:' + JSON.stringify(spec) + ',detect:function*(){}};'
    );
  }
  compare([
    {
      module: 'signal_engine',
      function: 'load_signals',
      args: [cycle],
      paths: [0],
      registry: true,
    },
  ]);
  assert.throws(() => S.ready_signals(cycle), /成环/);
});
test('all command entry points retain help and meaningful invalid-input exit status', () => {
  const commands = {
    trajectory: ['', 'nodes', 'select', 'range', 'node', 'candidates', 'stats'],
    fault_modes: [
      '',
      'list',
      'brief',
      'show',
      'routing',
      'signals',
      'check',
      'rules',
      'suggest',
    ],
    diagnosis_stage: [''],
    verify_output: [''],
    validate_fault_modes: [''],
    trace_bundle_to_trajectory: [''],
    evaluate_diagnosis: [''],
  };
  for (const [script, subcommands] of Object.entries(commands))
    for (const sub of subcommands) {
      const args = sub
        ? [...(script === 'trajectory' ? ['t.json'] : []), sub, '--help']
        : ['--help'];
      const py = command('py', script, args),
        js = command('js', script, args);
      assert.equal(js.status, 0, script + ' ' + sub);
      assert.equal(
        normalize(js.stdout).replace(/}\s+\.\.\./g, '} ...'),
        normalize(py.stdout).replace(/}\s+\.\.\./g, '} ...'),
        script + ' ' + sub
      );
    }
  for (const [script, args] of [
    ['verify_output', []],
    ['diagnosis_stage', ['unknown']],
    ['trajectory', ['missing.json', 'stats']],
    ['fault_modes', ['unknown']],
    ['evaluate_diagnosis', []],
  ]) {
    const py = command('py', script, args),
      js = command('js', script, args);
    assert.equal(js.status, py.status, script);
    assert.ok(js.stderr.length > 0);
  }
});
test('file verification identity, POSIX tokenization and Unicode evidence location match', () => {
  const cases = [];
  for (const value of [
    '/app/out.py',
    '/app/out.py/',
    '//server/out.py/',
    '///app/../out.py',
    'out.py',
    './out.py',
    '../out.py',
    '/应用/文件.js',
    null,
    '',
    '/app/a b',
  ])
    for (const cwd of [null, '/app', '//server/root/'])
      cases.push({
        module: 'verification_evidence',
        function: 'path_of',
        args: [value, cwd],
      });
  const commands = [
    'cat /app/out.py',
    'cat "/app/out.py"',
    'cat /app/out.py/',
    'cat /app/out.py && echo done',
    'cat /app/out.py;pwd',
    'cat /app/out.py\n',
    'cat "unterminated',
    'cat /app/out\\.py',
    'cat "a\\$b"',
    'cat a#b',
    'cat ""',
    'test -f /app/out.py',
    'sed -i s/a/b/ /app/out.py',
    'python3 -m pytest /app/out.py',
    'node /app/out.js',
    'cd /app && pytest out.py',
    'EDITOR_CREATE({"path":"/app/out.py"})',
  ];
  for (const cmd of commands) {
    cases.push({
      module: 'verification_evidence',
      function: 'arguments',
      args: [cmd],
    });
    for (const status of ['success', 'unknown', 'failure'])
      for (const output of [
        'observed',
        '[exit_code=0, working_dir=/app]',
        '{"stdout":"","stderr":"","exit_code":0}',
        'FAILED hidden',
      ])
        cases.push({
          module: 'verification_evidence',
          function: 'file_actions',
          args: [{ ...sample.events[0], input: cmd, output, status }],
        });
  }
  for (const text of [
    'Straße',
    'İstanbul',
    'ﬃ tool',
    'Σίσυφος',
    '中文 😀',
    '\r\nTool\r\n',
  ])
    cases.push({
      module: 'trajectory',
      function: 'signal_location',
      args: [
        { ...sample.events[0], output: text },
        'status_or_error',
        text.toUpperCase(),
      ],
    });
  compare(cases);
});
test('mode lint matches on missing, misplaced, unknown and mistyped schema fields', () => {
  const R = require(path.join(scripts, 'fault_mode_registry.js')),
    file = R.load_patterns()['exec.logic_error'].source,
    text = fs.readFileSync(file, 'utf8'),
    variants = [
      text.replace('schema = "fm/3"', 'schema = "fm/2"'),
      text.replace(/^name = .+$/m, 'name = "english"'),
      text.replace(/^silent_fault = .+$/m, 'silent_fault = "unknown"'),
      text.replace(/^signals = .+$/m, 'signals = ["unknown"]'),
      text.replace(/^signals = .+$/m, 'signals = ["recovered"]'),
      text.replace(/^signals = .+$/m, 'signals = [1]'),
      text.replace(/^signals = .+$/m, 'signals = "wrong"'),
      text.replace(/^observes = \[/m, 'extra_field = 1\nobserves = ['),
      text.replace('[diagnosis]', '[diagnosis]\nother = 1'),
      text.replace(
        '[diagnosis.root_cause]',
        '[diagnosis.root_cause]\nunknown = "x"'
      ),
      text.replace('fm = "exec.param_error"', 'fm = "exec.logic_error"'),
      text.replace('fm = "exec.param_error"', 'fm = "missing.mode"'),
      text + '\n[level]\nunknown = "x"\n',
      text + '\n[timeline]\norder = ["manifestation", "root_cause"]\n',
      text +
        '\n[timeline]\norder = ["root_cause", "missing", "manifestation"]\n',
      text +
        '\n[timeline]\norder = ["root_cause", "manifestation"]\n[[timeline.nodes]]\nid = "checkpoint"\ncategory = "x"\ndescription = "y"\nrequired = "yes"\n',
    ];
  const cases = [];
  for (const [i, t] of variants.entries()) {
    const dir = path.join(scratch, 'mode-' + i);
    fs.mkdirSync(dir);
    const f = path.join(dir, 'exec.logic_error.toml');
    fs.writeFileSync(f, t);
    cases.push({
      module: 'fault_mode_registry',
      function: 'lint',
      args: [R.default_fm_dir(), [f]],
      paths: [0],
    });
  }
  compare(cases);
});
test('local TOML reader matches fm/3 value grammar and rejects malformed documents', () => {
  const valid = [
    'a = "中\\u6587\\U0001F600"\n',
    'a = [1, -2, 3.5, true, false, "x",]\n',
    'a = { desc = "x", example = "y" }\n',
    '[diagnosis.root_cause]\ndesc = "x"\n[[bounds]]\nfm="one"\n[[bounds]]\nfm="two"\n',
    "a = '''\nfirst\nsecond\n'''\n",
    'a = """\nfirst\\\n   second\n"""\n',
    'a.b.c = 1\n',
    '"a.b" = 0xFF\n',
    'a = 1_000\nb = 0o17\nc = 0b10\n',
  ];
  const invalid = [
    'a = 1\na = 2\n',
    'a = [1 2]\n',
    'a = 1\n[a]\nx=2\n',
    'a = "unterminated\n',
    'a = "\\q"\n',
    'a = { x = 1, }\n',
    'a = 01\n',
    'a = +01\n',
    'a = 0b2\n',
    'a = trueish\n',
    '[a]\nx=1\n[a]\ny=2\n',
  ];
  valid.push(
    'a = """\r\nfirst\r\nsecond\r\n"""\r\n',
    '[[a.b]]\n[a.b.c]\nx=1\n[[a.b]]\n[a.b.c]\nx=2\n'
  );
  invalid.push(
    'a = "\x00"\n',
    'a = { x =\n1 }\n',
    'a =\n1\n',
    'a = {x=1}\na.y=2\n',
    'a=[]\n[[a]]\nx=1\n',
    'a.b=1\n[a]\nx=2\n'
  );
  const all = [...valid, ...invalid],
    expected = oracle(
      all.map((t) => ({ module: 'tomllib', function: 'loads', args: [t] }))
    ),
    parse = require(path.join(scripts, '_toml.js')).parse;
  for (const [i, t] of all.entries()) {
    let value, error;
    try {
      value = parse(t);
    } catch (e) {
      error = e;
    }
    if (expected[i].error) {
      assert.ok(error instanceof SyntaxError, t);
    } else {
      assert.ifError(error);
      assert.deepEqual(
        JSON.parse(JSON.stringify(value)),
        expected[i].result,
        t
      );
    }
  }
});

test('step selectors reject fractional and hexadecimal syntax like the reference', () => {
  const steps = Object.fromEntries(
    Array.from({ length: 15 }, (_, i) => [i, {}])
  );
  compare(
    [
      '0,2-4',
      ' 1 , 3-7 ',
      '4-2',
      '1_0',
      '',
      '1.0',
      '0x01',
      '1-',
      '-1',
      '1-2-3',
      'nope',
    ].map((expr) => ({
      module: 'trajectory',
      function: 'parse_select',
      args: [expr, steps],
    }))
  );
});

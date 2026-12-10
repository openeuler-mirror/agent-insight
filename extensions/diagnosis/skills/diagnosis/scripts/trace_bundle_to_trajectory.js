#!/usr/bin/env node
'use strict';
const C = require('./_common');
const { truth: yes, str, isObject: obj } = C;
const or = (...vs) => vs.find(yes) ?? vs.at(-1);
const BUNDLE_FORMAT = 'agent-insight.trace-bundle';
const OK_STATES = new Set(['success', 'completed', 'ok', 'passed', 'done']);
const FAIL_STATES = new Set([
  'error',
  'failed',
  'failure',
  'rejected',
  'timeout',
  'cancelled',
  'canceled',
]);
const COLLECTOR_TITLES = {
  qoder: 'Qoder session',
  qwencode: 'Qwen Code Session',
  llamaindex: 'LlamaIndex Session',
  langfuse: 'Langfuse LangGraph Session',
  'langfuse-langgraph': 'Langfuse LangGraph Session',
  jiuwenswarm: 'jiuwenswarm run',
};
function state_name(state) {
  return str(or(obj(state) ? state.status : state, ''))
    .trim()
    .toLowerCase();
}
function status_of_state(state) {
  const s = state_name(state);
  return !s
    ? null
    : FAIL_STATES.has(s)
      ? 'failure'
      : OK_STATES.has(s)
        ? 'success'
        : 'unknown';
}
function spacedJSON(value, sorted = false) {
  if (Array.isArray(value))
    return '[' + value.map((v) => spacedJSON(v, sorted)).join(', ') + ']';
  if (obj(value))
    return (
      '{' +
      (sorted ? Object.keys(value).sort() : Object.keys(value))
        .map((k) => JSON.stringify(k) + ': ' + spacedJSON(value[k], sorted))
        .join(', ') +
      '}'
    );
  return JSON.stringify(value);
}
function as_text(value) {
  return value == null
    ? ''
    : typeof value === 'string'
      ? value
      : spacedJSON(value);
}
function call_command(call) {
  const fn = or(call.function, {}),
    name = str(or(fn.name, call.name, 'tool'));
  let args = fn.arguments === undefined ? call.arguments : fn.arguments;
  if (args == null && obj(call.state)) args = call.state.input;
  const cmd = as_text(args).trim();
  if (cmd.startsWith('{'))
    try {
      const data = JSON.parse(cmd);
      if (obj(data)) {
        for (const key of [
          'command',
          'cmd',
          'file_path',
          'path',
          'pattern',
          'query',
          'name',
        ])
          if (Object.hasOwn(data, key)) {
            const v = as_text(data[key]).trim();
            return v ? `${name}: ${v}` : name;
          }
        return `${name}: ${spacedJSON(data, true)}`;
      }
    } catch {}
  return cmd ? `${name}: ${cmd}` : name;
}
function call_result(call) {
  return (
    call.output ??
    call.result ??
    (obj(call.state) ? call.state.output : null) ??
    null
  );
}
function role_of(item) {
  const role = str(or(item.role, item.type, ''))
    .trim()
    .toLowerCase();
  return item.trace_kind === 'user' || role === 'human' ? 'user' : role;
}
function interaction_view(item) {
  const response = item.responseMessage,
    view = obj(response) ? { ...response, ...item } : item;
  if (obj(response) && !yes(view.content) && yes(response.text))
    view.content = response.text;
  const calls = or(view.tool_calls, view.toolCalls);
  return yes(calls) ? { ...view, tool_calls: calls } : view;
}
function captured_user(item) {
  return (
    role_of(item) === 'user' &&
    !yes(or(item.trace_synthetic, item.traceReconstruction))
  );
}
function message_text(value) {
  return Array.isArray(value)
    ? value
        .filter(
          (p) =>
            typeof p === 'string' ||
            (obj(p) &&
              [
                'text',
                'input_text',
                'output_text',
                'reasoning',
                'thinking',
              ].includes(p.type))
        )
        .map((p) =>
          typeof p === 'string'
            ? p
            : message_text(p.text === undefined ? p.content : p.text)
        )
        .join('\n')
    : as_text(value);
}
function request_messages(value) {
  if (typeof value === 'string')
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  if (obj(value)) value = value.messages;
  return Array.isArray(value) ? value : [];
}
function timestamp_of(item) {
  const v = or((item.timeInfo ?? {}).created, item.timestamp);
  if (typeof v === 'number' && v > 0) return v < 100000000000 ? v : v / 1000;
  if (typeof v === 'string') {
    const time = Date.parse(v);
    if (Number.isFinite(time)) return time / 1000;
  }
  return null;
}
const error_text = (v) => as_text(obj(v) ? v.message : v).trim();
function exit_code_of(...records) {
  for (const rec of records)
    if (obj(rec))
      for (const key of ['exit_code', 'exitCode', 'returncode', 'returnCode'])
        if (typeof rec[key] !== 'boolean' && /^[+-]?\d+$/.test(str(rec[key])))
          return Number(rec[key]);
  return null;
}
function structured_status(value, error = '', exit_code = null) {
  return yes(error) ||
    (exit_code != null &&
      Number.isFinite(Number(exit_code)) &&
      Math.trunc(Number(exit_code)) !== 0)
    ? 'failure'
    : (status_of_state(value) ?? 'unknown');
}
const observed_signal = (record, state) =>
  or(
    record.observed_signal,
    state_name(state) === 'timeout' ? 'timeout_killed' : null
  );
function root_execution(bundle) {
  const id = str(or(bundle.rootExecutionId, '')),
    execs = or(bundle.executions, []);
  return (
    execs.find((n) => str((n.execution ?? {}).id) === id) ?? execs[0] ?? {}
  );
}
const ws = (s) =>
  str(or(s, ''))
    .trim()
    .split(/[\s\x1c-\x1f]+/u)
    .join(' ');
function span_interactions(session) {
  return (session.langfuseTraceNodes ?? [])
    .filter((s) => s.visibility !== 'collapsed' && yes(s.spanId))
    .map((span) => {
      const output = span.output ?? null,
        model_output = obj(output) && span.kind === 'llm' ? output : {};
      return {
        role: { llm: 'assistant', tool: 'tool' }[span.kind] ?? 'trace',
        trace_kind: span.kind ?? null,
        trace_name: span.name ?? null,
        content:
          model_output.content === undefined
            ? model_output.text === undefined
              ? output
              : model_output.text
            : model_output.content,
        reasoning_content: model_output.reasoning_content ?? null,
        status: span.status ?? null,
        trace_args: span.kind === 'tool' ? (span.input ?? null) : null,
        error: span.status === 'error' ? (span.statusMessage ?? null) : null,
        timestamp: span.startedAt ?? null,
        model: span.model ?? null,
        tool_call_id: span.toolCallId ?? null,
        requestMessages:
          span.kind === 'llm' ? request_messages(span.input) : [],
        _source_span: span.spanId,
      };
    });
}
function iter_steps(node, keep_system, excluded_user_inputs) {
  const session = or(node.session, {}),
    execution = or(node.execution, {}),
    default_agent = str(or(execution.agentName, execution.framework, 'agent'));
  const interactions = (session.interactions ?? []).map((item) =>
    obj(item) ? interaction_view(item) : item
  );
  const first_user = interactions.findIndex(
      (i) => obj(i) && role_of(i) === 'user'
    ),
    title = COLLECTOR_TITLES[str(or(execution.framework, '')).toLowerCase()];
  if (
    first_user >= 0 &&
    title &&
    message_text(interactions[first_user].content).trim() === title
  )
    interactions[first_user] = {
      ...interactions[first_user],
      trace_synthetic: true,
    };
  const span_ids = new Set(interactions.filter(obj).map((i) => i.spanId)),
    by_span = new Map(
      (session.langfuseTraceNodes ?? [])
        .filter((s) => yes(s.spanId))
        .map((s) => [s.spanId, s])
    );
  const tool_spans = new Map(
    [...by_span.values()]
      .filter(
        (s) =>
          s.kind === 'tool' && yes(s.toolCallId) && s.visibility !== 'collapsed'
      )
      .map((s) => [s.toolCallId, s])
  );
  const returned_ids = new Set(
    interactions
      .filter(
        (i) =>
          obj(i) &&
          yes(i.tool_call_id) &&
          (role_of(i) === 'tool' || i.trace_kind === 'tool')
      )
      .map((i) => i.tool_call_id)
  );
  const request_return_ids = new Set(
    interactions
      .filter(obj)
      .flatMap((i) => request_messages(i.requestMessages))
      .filter(
        (m) =>
          obj(m) && role_of(m) === 'tool' && typeof m.tool_call_id === 'string'
      )
      .map((m) => m.tool_call_id)
  );
  const call_ids = new Set(
    interactions
      .filter(obj)
      .flatMap((i) => i.tool_calls ?? [])
      .filter((c) => obj(c) && yes(c.id))
      .map((c) => c.id)
  );
  const represented = new Set([
    ...returned_ids,
    ...request_return_ids,
    ...call_ids,
  ]);
  const extra = span_interactions(session).filter(
    (i) => !span_ids.has(i._source_span) && !represented.has(i.tool_call_id)
  );
  interactions.push(...extra);
  const seen_users = new Set(
      interactions
        .filter((i) => obj(i) && captured_user(i))
        .map((i) => ws(message_text(or(i.content, i.parts))))
    ),
    seen_returns = new Set(returned_ids),
    steps = [];
  for (const [index, item] of interactions.entries()) {
    if (!obj(item)) continue;
    const source_ref = {
      executionId: execution.id ?? null,
      ...(yes(item._source_span)
        ? { spanId: item._source_span }
        : { interactionIndex: index }),
    };
    const role = role_of(item),
      agent = str(or(item.agent, default_agent)),
      content = message_text(
        or(
          item.content,
          ['user', 'system', 'developer'].includes(role) ? item.parts : null
        )
      ).trim(),
      calls = or(item.tool_calls, []),
      timestamp = timestamp_of(item);
    const append = (
      event_type,
      {
        source = source_ref,
        input_text = null,
        belief = null,
        output = null,
        error = null,
        status = 'unknown',
        ...meta
      } = {}
    ) =>
      steps.push({
        agent_name: agent,
        event_type,
        input: input_text,
        belief,
        output,
        error,
        status,
        _timestamp: timestamp,
        meta: { source: 'agent-insight', source_refs: [source], role, ...meta },
      });
    let messages = request_messages(item.requestMessages),
      input_span = null;
    if (!messages.length && yes(item.spanId)) {
      input_span = by_span.get(item.spanId);
      messages = request_messages(input_span?.input);
    }
    for (const [mi, message] of messages.entries()) {
      if (!obj(message)) continue;
      const text = message_text(message.content).trim(),
        source = {
          ...source_ref,
          messageIndex: mi,
          ...(input_span ? { spanId: input_span.spanId } : {}),
        },
        id = message.tool_call_id;
      if (
        role_of(message) === 'tool' &&
        typeof id === 'string' &&
        !seen_returns.has(id)
      ) {
        seen_returns.add(id);
        const span = tool_spans.get(id) ?? {},
          status =
            span.status === 'error'
              ? span.status
              : or(message.status, span.status),
          error = error_text(
            or(message.error, status === 'error' ? span.statusMessage : null)
          ),
          code = exit_code_of(message, message.content, span.output);
        append('tool_result', {
          source,
          output: text,
          error: error || null,
          role: 'tool',
          status: structured_status(status, error, code),
          tool: or(message.name, span.name) ?? null,
          call_id: id,
          returncode: code,
        });
        continue;
      }
      if (!captured_user(message)) continue;
      const key = ws(text);
      if (key && !seen_users.has(key)) {
        seen_users.add(key);
        append('user_input', { source, output: text, role: 'user' });
      }
    }
    if (role === 'user') {
      if (content) {
        if (captured_user(item)) append('user_input', { output: content });
        else excluded_user_inputs.push(source_ref);
      }
      continue;
    }
    if (['system', 'developer'].includes(role)) {
      if (keep_system && content && !yes(item.trace_synthetic))
        append('system_prompt', { output: content });
      continue;
    }
    let error = error_text(or(item.error, item.error_summary)),
      state = or(item.trace_status, item.status, item.state);
    if ((role === 'tool' || item.trace_kind === 'tool') && !calls.length) {
      let result = item.trace_output ?? item.content;
      const item_state = state,
        span = or(
          by_span.get(item.spanId),
          tool_spans.get(item.tool_call_id),
          {}
        );
      if (span.kind === 'tool') {
        result ??= span.output;
        if (span.status === 'error') {
          error = error || error_text(span.statusMessage);
          state = 'error';
        } else if ([null, 'unknown'].includes(status_of_state(state)))
          state = span.status;
      }
      const code = exit_code_of(item, item_state, result, span.output),
        source =
          span.kind === 'tool'
            ? { ...source_ref, spanId: span.spanId }
            : source_ref;
      append('tool_result', {
        source,
        input_text:
          as_text(or(item.trace_args, item.arguments, span.input)) || null,
        output: message_text(result),
        error: error || null,
        status: structured_status(state, error, code),
        returncode: code,
        observed_signal: observed_signal(item, state),
        role: 'tool',
        tool: or(item.trace_name, item.name) ?? null,
        call_id: item.tool_call_id ?? null,
      });
      continue;
    }
    let parts = or(item.content_blocks, item.parts, item.content);
    parts = Array.isArray(parts) ? parts.filter(obj) : [];
    const reasoning = or(
        item.reasoning_content,
        item.reasoning,
        item.thinking,
        message_text(
          parts.filter((p) => ['thinking', 'reasoning'].includes(p.type))
        )
      ),
      plain =
        !Array.isArray(item.content) && content !== reasoning ? content : '',
      written = or(
        message_text(
          parts.filter((p) => ['text', 'output_text'].includes(p.type))
        ),
        plain
      ),
      model =
        item.trace_kind === 'llm' ||
        ['assistant', 'subagent', 'opencode'].includes(role),
      belief = C.unique(
        [reasoning, written]
          .filter((p) => typeof p === 'string' && p.trim())
          .map((p) => p.trim())
      ).join('\n');
    if (!calls.length) {
      if (role || yes(item.trace_kind) || content || error)
        append(model ? 'agent.step' : 'observation', {
          belief: model ? belief || null : null,
          output: model
            ? written || null
            : content || as_text(item.trace_output) || null,
          error: error || null,
          status: structured_status(state, error),
          role: model ? 'assistant' : role,
        });
      continue;
    }
    const submission =
      item.trace_name === 'Bench submission summary' ? written : '';
    let model_text = submission ? reasoning : belief;
    for (const [ci, call] of calls.entries()) {
      if (!obj(call)) continue;
      const command = call_command(call),
        call_id = call.id ?? null,
        span =
          !returned_ids.has(call_id) && !request_return_ids.has(call_id)
            ? (tool_spans.get(call_id) ?? {})
            : {};
      let result = call_result(call);
      result ??= span.output ?? null;
      const out = as_text(result),
        call_state = call.state;
      let failure = error_text(
        or(call.error, obj(call_state) ? call_state.error : null)
      );
      const code = exit_code_of(call, call_state, result, span.output);
      state = state_name(call_state) ? call_state : call.status;
      if (span.status === 'error') {
        failure = failure || error_text(span.statusMessage);
        state = 'error';
      } else if ([null, 'unknown'].includes(status_of_state(state)))
        state = or(span.status, state);
      const mirrored = !!(
          model_text &&
          out &&
          ws(out).includes(ws(model_text))
        ),
        source = {
          ...source_ref,
          toolCallIndex: ci,
          ...(yes(span) ? { spanId: span.spanId } : {}),
        };
      append('agent.step', {
        source,
        belief: mirrored ? null : model_text || null,
        output: result != null ? `${command}\n-> ${out}` : command,
        error: failure && !ws(out).includes(ws(failure)) ? failure : null,
        status: structured_status(state, failure, code),
        role: model ? 'assistant' : role,
        tool: or(call.function?.name, call.name, 'tool'),
        call_id,
        returncode: code,
        observed_signal: observed_signal(call, state),
        ...(submission && ci === 0 ? { submission_summary: submission } : {}),
      });
      if (!mirrored) model_text = '';
    }
  }
  if (extra.length) {
    const timed = steps
      .filter((s) => s._timestamp != null)
      .sort((a, b) => a._timestamp - b._timestamp);
    let i = 0;
    return steps.map((s) => (s._timestamp != null ? timed[i++] : s));
  }
  return steps;
}
function convert(
  bundle,
  goal_override = '',
  keep_system = false,
  max_steps = 0
) {
  const fmt = str(or(bundle.format, ''));
  if (fmt !== BUNDLE_FORMAT)
    C.fail(
      `输入不是 agent-insight trace bundle（format=${C.repr(fmt)}）。\n请在 http://localhost:3000/trace 选择一条轨迹点「导出」，或调 /api/observe/traces/export?executionId=<id>&user=<user>。`
    );
  const root = root_execution(bundle),
    root_id = str(or(root.execution?.id, bundle.rootExecutionId, 'trace')),
    execs = [root, ...(bundle.executions ?? []).filter((n) => n !== root)],
    excluded = [];
  let goal = goal_override.trim(),
    goal_step = null,
    ordered = [];
  for (const node of execs) {
    const execution = or(node.execution, {}),
      steps = iter_steps(node, keep_system, excluded);
    if (yes(execution.isSubagent))
      for (const st of steps) {
        st.agent_name = str(
          or(execution.subagentName, execution.agentName, 'subagent')
        );
        st.meta.is_subagent = true;
      }
    ordered.push(...steps);
  }
  if (ordered.length && ordered.every((s) => s._timestamp != null))
    ordered.sort((a, b) => a._timestamp - b._timestamp);
  if (max_steps && ordered.length > max_steps)
    ordered = ordered.slice(0, max_steps);
  const events = ordered.map((st, i) => {
    const event_id = `${root_id}#s${i + 1}`;
    if (
      !goal &&
      st.event_type === 'user_input' &&
      st.meta.source_refs[0].executionId === root_id
    ) {
      goal = st.output;
      goal_step = event_id;
    }
    const { _timestamp, ...rest } = st;
    return { event_id, step_index: i, ...rest, parent_id: null, artifacts: [] };
  });
  const ex = root.execution ?? {};
  return {
    trace_id: root_id,
    goal,
    ...(goal_step ? { goal_event_id: goal_step } : {}),
    metadata: {
      step_semantics: 'all_events',
      source: 'agent-insight trace bundle',
      ...(excluded.length ? { excluded_user_inputs: excluded } : {}),
      provenance: {
        format: fmt,
        version: bundle.version ?? null,
        exportedAt: bundle.exportedAt ?? null,
        rootExecutionId: root_id,
        framework: ex.framework ?? null,
        agentName: ex.agentName ?? null,
        model: ex.model ?? null,
        subagent_count: execs.filter((n) => yes(n.execution?.isSubagent))
          .length,
        interaction_count: execs.reduce(
          (n, e) => n + (e.session?.interactions ?? []).length,
          0
        ),
      },
    },
    events,
  };
}
function main(argv = process.argv.slice(2)) {
  const a = require('./_cli').parse(argv, {
    flags: ['--keep-system'],
    values: ['--out', '--goal', '--max-steps'],
    positionals: ['bundle'],
    defaults: { out: 'trajectory.json', goal: '', max_steps: 0 },
    integers: ['max_steps'],
  });
  if (!C.fs.existsSync(a.bundle)) {
    console.error('文件不存在：' + a.bundle);
    return 1;
  }
  let bundle;
  try {
    bundle = C.read(a.bundle);
  } catch (e) {
    console.error('JSON 解析失败：' + e.message);
    return 1;
  }
  const t = convert(bundle, a.goal, a.keep_system, a.max_steps);
  if (!t.events.length) {
    console.error('转换结果为空：该 bundle 里没有可用的 interaction。');
    return 2;
  }
  if (!t.goal)
    console.error(
      '[提示] 未采集到根轨迹用户输入。继续基于轨迹诊断，仅在有证据时判断需求违背。'
    );
  C.write(a.out, t);
  console.log(
    `written: ${a.out}  ${t.events.length} 个事件（status: ${C.repr(C.counter(t.events.map((e) => e.status)))}；event_type: ${C.repr(C.counter(t.events.map((e) => e.event_type)))}）`
  );
  console.log('trace_id: ' + t.trace_id);
  console.log(
    'goal: ' + (t.goal ? C.lines(C.slice(t.goal, 0, 80))[0] : '(空)')
  );
  return 0;
}
module.exports = {
  BUNDLE_FORMAT,
  state_name,
  status_of_state,
  as_text,
  call_command,
  call_result,
  role_of,
  interaction_view,
  captured_user,
  message_text,
  request_messages,
  timestamp_of,
  error_text,
  exit_code_of,
  structured_status,
  observed_signal,
  root_execution,
  span_interactions,
  iter_steps,
  convert,
  main,
};
if (require.main === module) C.main(main);

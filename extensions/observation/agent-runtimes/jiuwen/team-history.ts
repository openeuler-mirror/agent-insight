import { createHash } from 'node:crypto';

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const text = (value: unknown) => typeof value === 'string' && value.trim() && value.length <= 160 ? value : undefined;
function args(raw: unknown) {
  try { return record(typeof raw === 'string' ? JSON.parse(raw) : raw); }
  catch { return {}; }
}
const timestamp = (seconds: number) => String(BigInt(Math.round(seconds * 1e6)) * 1000n);
const attributes = (values: Record<string, string | boolean>) =>
  Object.entries(values).map(([key, value]) => ({ key, value: typeof value === 'boolean'
    ? { boolValue: value } : { stringValue: value } }));

// The enterprise gateway may shorten a tool result even when its SKILL.md is complete.
// Require the complete rendered file tree and an independently closed structured body.
// Truncation of the duplicate tree is harmless only when its entire visible prefix matches.
function loadedPackage(result: Fields | null | undefined, name: string) {
  if (!result || result.success !== true || result.tool_name !== 'skill_tool' ||
      typeof result.rendered_result !== 'string' || typeof result.result !== 'string' ||
      !/^[\w.-]+$/.test(name) || result.rendered_result.length > 65536) return;
  const layout = name + '/\n└── SKILL.md';
  const suffix = '\n## Directory layout\n```\n' + layout + '\n```';
  const rendered = result.rendered_result.trimEnd();
  if (!rendered.endsWith(suffix)) return;
  const body = rendered.slice(0, -suffix.length);
  if (!body.startsWith('---\nname: ' + name + '\n') || !body.includes('\n---\n') ||
      /['\\\r\t]/.test(body) || body.includes('## Directory layout')) return;
  const start = /^success=True data=\{'skill_directory': '([^'\\]+)', 'skill_content': '/.exec(result.result);
  if (!start?.[1].endsWith('/' + name)) return;
  const closed = body.replaceAll('\n', '\\n') + "', 'directory";
  const structured = result.result.slice(start[0].length);
  if (!structured.startsWith(closed)) return;
  const tail = structured.slice(closed.length);
  const tree = "_tree': ['" + layout.replace('\n', '\\n') + "']";
  if (!(tail.startsWith(tree) || (result.truncated === true && tree.startsWith(tail))) ||
      result.result.includes("'directory_tree_truncated': True") || result.result.includes("'skill_content_truncated': True")) return;
  // Match the catalog's sorted file-entry digest without exporting any content or paths.
  return 'sha256:' + createHash('sha256').update(JSON.stringify([['SKILL.md', body]])).digest('hex');
}

/** Project only observed events. No inferred skill versions, model spans, tool bodies or prompt transcripts. */
export function encodeTeamHistory(records: unknown[], run: {
  session: string; request: string; team: string; traceId: string; rootId: string; prompt: string;
  asset: string; source: string; leaderTime: number; roles?: readonly { id: string }[];
}) {
  const { session, request, team, traceId, rootId } = run;
  const rows = records.map(record).filter(r => r.team_id === team && !r.parent_team_id &&
    typeof r.timestamp === 'number' && r.timestamp > 0 && r.timestamp < 1e10);
  if (!rows.length || rows.length > 1000) return;
  const id = (...parts: string[]) => createHash('sha256').update(JSON.stringify([traceId, team, ...parts])).digest('hex').slice(0, 16);
  const subject = (name: string) => ({
    'openjiuwen.execution.subject.id': name, 'openjiuwen.execution.subject.display_name': name,
    'openjiuwen.execution.subject.kind': name === 'leader' ? 'team_leader' : 'team_member',
  });
  const span = (spanId: string, name: string, start: number, end: number, fields: Record<string, string | boolean>, parentSpanId?: string) => ({
    traceId, spanId, ...(parentSpanId && { parentSpanId }), name,
    startTimeUnixNano: timestamp(start), endTimeUnixNano: timestamp(end), attributes: attributes(fields),
  });
  const times = rows.map(r => Number(r.timestamp));
  const spans = [span(rootId, 'team.' + run.asset, Math.min(...times), Math.max(...times, run.leaderTime), {
    ...subject('leader'), kind: 'agent', 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'leader',
    'gen_ai.conversation.id': session, 'task.id': session, 'agentteam.team.id': team, 'openjiuwen.request.id': request,
    'evaluation.team.source': run.source, 'evaluation.team.asset': run.asset, 'evaluation.team.evidence': 'team.history.get',
    ...(run.roles?.length && { 'evaluation.team.roles': JSON.stringify(run.roles.map(r => r.id)) }),
    input: run.prompt,
  })];
  const results = new Map<string, Fields | null>();
  const owner = (row: Fields) => row.role === 'leader' ? 'leader' :
    row.role === 'teammate' && row.member_name !== 'leader' ? text(row.member_name) : undefined;
  const members = new Map<string, number[]>();
  for (const r of rows) {
    const who = owner(r);
    if (!who) continue;
    if (who !== 'leader') {
      const seen = members.get(who) ?? [];
      seen.push(Number(r.timestamp));
      members.set(who, seen);
    }
    if (r.event_type === 'chat.tool_result' && text(r.tool_call_id)) {
      const key = JSON.stringify([who, r.tool_call_id]);
      results.set(key, results.has(key) ? null : r);
    }
  }
  for (const [name, stamps] of members) {
    spans.push(span(id('member', name), 'invoke_agent ' + name, Math.min(...stamps), Math.max(...stamps), {
      ...subject(name), kind: 'agent', 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': name,
      'openjiuwen.execution.subject.parent_id': 'leader', 'evaluation.team.evidence': 'team.history.get',
    }, rootId));
  }
  for (const r of rows) {
    const who = owner(r);
    if (!who || r.event_type !== 'chat.tool_call') continue;
    const call = record(r.tool_call);
    const tool = text(call.name);
    const key = text(call.tool_call_id);
    if (!key || !tool) continue;
    const result = results.get(JSON.stringify([who, key]));
    const start = Number(r.timestamp);
    const end = result ? Math.max(start, Number(result.timestamp)) : start;
    const input = args(call.arguments);
    const skill = tool === 'skill_tool' ? text(input.skill_name ?? input.name ?? input.skill) : undefined;
    const recipient = tool === 'send_message' ? text(input.recipient ?? input.to ?? input.target) : undefined;
    const task = text(input.task_id);
    const success = result?.success;
    const digest = skill && result && Number(result.timestamp) >= start ? loadedPackage(result, skill) : undefined;
    spans.push(span(id('call', who, key), skill ? 'skill ' + skill : tool, start, end, {
      ...subject(who), kind: skill ? 'skill' : 'tool', 'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': tool, 'gen_ai.tool.call.id': key,
      'evaluation.team.evidence': 'team.history.get',
      ...(success === false && { 'otel.status_code': 'ERROR' }),
      // A name in team history cannot pin a catalog version, even for successful embedded skills.
      ...(skill && { 'skill.name': skill,
        ...(digest ? { 'evaluation.team.package_digest': digest } : { 'agent_insight.skill.binding_unverified': true }),
        'gen_ai.tool.call.arguments': JSON.stringify({ skill_name: skill }) }),
      ...(recipient && { 'agentteam.message.id': key, 'agentteam.message.recipient': recipient }),
      ...(task && { 'agentteam.task.id': task }),
      ...(typeof success === 'boolean' && { 'tool.status': success ? 'completed' : 'failed' }),
    }, who === 'leader' ? rootId : id('member', who)));
  }
  if (spans.length > 1024 || new Set(spans.map(s => s.spanId)).size !== spans.length) return;
  return { resourceSpans: [{
    resource: { attributes: attributes({ 'service.name': 'jiuwenswarm-agent', 'agent.insight.framework': 'openjiuwen' }) },
    scopeSpans: [{ scope: { name: 'agent-insight.jiuwen.team-history' }, spans }],
  }] };
}

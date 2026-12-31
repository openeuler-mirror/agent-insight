import { logTimingPolicies, logTraceSource } from '../application/log-trace-timing';
import { jiuwenFrameworkSql, jiuwenHttpSpanSql, jiuwenNativeMainTurnSql, jiuwenPrimaryNameSql, jiuwenPrimaryReportsSql, jiuwenProcessAgentStepSql, jiuwenSkillLoaderSql, jiuwenUserMessagePrefixes } from './jiuwen-otlp';

const attribute = (key: string, span = 'attributes') => `JSONExtractString(${span}, '${key}')`;
const attributePresent = (key: string, span = 'attributes') =>
  `if(empty(trimBoth(${attribute(key, span)})), NULL, ${attribute(key, span)})`;
const numeric = (key: string, span = 'attributes') => {
  const raw = `JSONExtractRaw(${span}, '${key}')`;
  const parsed = `toFloat64OrNull(trim(BOTH '"' FROM ${raw}))`;
  return `if(isFinite(${parsed}) AND ${parsed} >= 0
    AND (NOT startsWith(${raw}, '"') OR match(${raw}, '^"[0-9]+([.][0-9]+)?"$')), ${parsed}, NULL)`;
};
const text = (...keys: string[]) => `coalesce(${keys.map(key => attributePresent(key)).join(',')})`;
const number = (...keys: string[]) => `coalesce(${keys.map(key => numeric(key)).join(',')})`;
const model = ['gen_ai.response.model', 'gen_ai.request.model', 'model'];
const isModel = (span: string) => `(${attribute('kind', span)} = 'llm' OR ${attribute('gen_ai.operation.name', span)}
  IN ('chat','generate_content','text_completion','embeddings'))`;
const isTool = (span: string) => `(${attribute('kind', span)} = 'tool' OR
  (${attribute('gen_ai.operation.name', span)} = 'execute_tool' AND NOT ${jiuwenSkillLoaderSql(span)}))`;
const subjectId = (fields: string) => `trimBoth(${attribute('openjiuwen.execution.subject.id', fields)})`;
const names = ['subagentName', 'agentName', 'agent.name', 'gen_ai.agent.name'];
const children = 'measured_spans';
const modelSpans = 'language_spans';
const toolSpans = 'tool_spans';
const elapsed = (start: string, end: string) => `toFloat64(toInt128(${end}) - toInt128(${start})) / 1000000`;
const spanDuration = (span: string) => elapsed(span + '.3', span + '.4');
const sumKnown = (collection: string, selector: string) => `arrayReduce('sumOrNull', arrayMap(s -> ${selector}, ${collection}))`;
const value = (key: string) => numeric(key, 's.6');
const selectString = (...keys: string[]) => `coalesce(${keys.map(key => attributePresent(key, 's.6')).join(',')})`;
const loggedFramework = attribute('agent_insight.framework', 's.6');
const sameLoggedFramework = `${loggedFramework}=log_timing_framework AND ${attribute('agent_insight.source', 's.6')}='${logTraceSource}'`;
const timingEvent = attribute('event.name', 's.6');
const among = (field: string, values: readonly string[]) => values.length ? `${field} IN (${values.map(value => `'${value}'`).join(',')})` : 'false';
const eventFor = (names: readonly string[]) => among(timingEvent, names);
const timingCondition = (condition: (policy: typeof logTimingPolicies[number]) => string) =>
  `(${logTimingPolicies.map(policy => `(log_timing_framework='${policy.framework}' AND ${condition(policy)})`).join(' OR ')})`;
const timingAttribute = (key: (policy: typeof logTimingPolicies[number]) => string | undefined) =>
  `multiIf(${logTimingPolicies.map(policy => `log_timing_framework='${policy.framework}',${attribute(key(policy) ?? '', 's.6')}`).join(',')},'')`;
const ignoredSource = timingCondition(policy => among(attribute('query_source', 's.6'), policy.ignoredSources ?? []));
const runId = timingAttribute(policy => policy.backgroundRun);
const foreground = `${sameLoggedFramework} AND NOT ${ignoredSource} AND NOT has(ignored_log_runs,${runId})`;
const logPrompt = `(${attribute('role', 's.6')}='user' AND ${timingCondition(policy => eventFor([policy.prompt]))})`;
const observedOutcome = timingCondition(policy => eventFor(policy.outcomes));
const completedAtEnd = timingCondition(policy => eventFor(policy.completedAtEnd ?? []));
const fallbackStart = timingCondition(policy => eventFor(policy.fallback ? [policy.fallback.begin] : []));
const fallbackOutcome = timingCondition(policy => eventFor(policy.fallback?.outcomes ?? []));
const timingEnd = timingCondition(policy => eventFor(policy.terminal ? [policy.terminal] : []));
const emptyTiming = "tuple(toUInt64(0),toUInt64(0),toUInt64(0),toUInt8(0),'')";
const logDuration = `arrayFold((acc, point) -> multiIf(point.2=1,
    tuple(point.1,toUInt64(0),toUInt64(acc.3+if(acc.2>0,acc.2-acc.1,0)),toUInt8(acc.4 OR acc.2>0),point.3),
    acc.1=0 OR (notEmpty(acc.5) AND notEmpty(point.3) AND acc.5!=point.3),acc,
    point.2=3,tuple(toUInt64(0),toUInt64(0),toUInt64(acc.3+point.1-acc.1),toUInt8(1),''),
    tuple(acc.1,point.1,acc.3,acc.4,acc.5)),
  arraySort(arrayFilter(point -> point.2>0,arrayMap(s ->
    tuple(if(${completedAtEnd},ifNull(s.4,s.3),s.3),multiIf(NOT (${foreground}),0,
      if(has_log_prompt,${logPrompt},${fallbackStart}),1,
      if(has_log_prompt,${timingEnd},${fallbackOutcome}),3,
      has_log_prompt AND ${observedOutcome},2,0),
      if(has_log_prompt,${timingAttribute(policy => policy.correlation)},${timingAttribute(policy => policy.fallback?.correlation)})), trace_spans))),${emptyTiming})`;

const firstPrompt = (spans: string, input: string, last = false) => `nullIf(${last ? 'arrayLast' : 'arrayFirst'}(prompt -> NOT empty(trimBoth(prompt)),
  arrayMap(s -> ifNull(${input}, ''), arraySort(s -> (s.3,s.1), ${spans}))), '')`;
const rawMessages = (key: string, fields: string) => `coalesce(${attributePresent(key, fields)}, JSONExtractRaw(${fields}, '${key}'))`;
const userMessage = (messages: string) => `arrayFirst(message -> lowerUTF8(trimBoth(coalesce(${attributePresent('role','message')},
  ${attributePresent('type','message')}, 'user'))) IN ('user','human')
  AND ${attributePresent('content','message')} IS NOT NULL,
  if(startsWith(trimBoth(${messages}), '{'), JSONExtractArrayRaw(${messages}, 'messages'),
    JSONExtractArrayRaw(${messages})))`;
const harborModelSpans = `arrayFilter(s -> s.1 != root_key AND NOT s.7 AND
  (${isModel('s.6')} OR upperUTF8(${attribute('openinference.span.kind','s.6')}) = 'LLM'), ${children})`;
const harborOtlp = (span: string) => `${attribute('service.name', span)}='harbor' AND ${attribute('agent_insight.source', span)}='otlp'`;
const harborInputTokens = (span: string) => `coalesce(${numeric('gen_ai.usage.input_tokens', span)}, ${numeric('llm.token_count.prompt', span)})`;
const harborOutputTokens = (span: string) => `coalesce(${numeric('gen_ai.usage.output_tokens', span)}, ${numeric('llm.token_count.completion', span)})`;
const harborTokenUsage = (span: string) => {
  const input = harborInputTokens(span), output = harborOutputTokens(span);
  return `coalesce(${numeric('gen_ai.usage.total_tokens', span)}, ${numeric('llm.token_count.total', span)},
    if(${input} IS NULL AND ${output} IS NULL, NULL, coalesce(${input},0)+coalesce(${output},0)))`;
};
const legacyHarborModels = `arrayFilter(s -> (${harborOtlp('s.6')}) AND
  (${attribute('gen_ai.operation.name','s.6')}='chat' OR
    (empty(${attribute('gen_ai.operation.name','s.6')}) AND
      (if(legacy_harbor_opencode, upperUTF8(${attribute('openinference.span.kind','s.6')})='LLM',
        ${attribute('witty.agent.name','s.6')}='xiaoo' AND lowerUTF8(${attribute('gen_ai.span.kind','s.6')})='llm')))), ${children})`;
export function harborModelPromptSql(fields: string, xiaoo = false) {
  const input = attribute('input.value', fields);
  const plain = xiaoo ? `, if(NOT startsWith(trimBoth(${input}), '[') AND NOT startsWith(trimBoth(${input}), '{'),
    ${attributePresent('input.value', fields)}, NULL)` : '';
  return `coalesce(${attributePresent('content', userMessage(rawMessages('input.value', fields)))},
    ${attributePresent('content', userMessage(rawMessages('gen_ai.input.messages', fields)))},
    ${attributePresent('gen_ai.prompt', fields)}${plain})`;
}
const firstHarborPrompt = firstPrompt(harborModelSpans, harborModelPromptSql('s.6'));
const firstXiaooPrompt = firstPrompt(modelSpans, selectString('gen_ai.prompt','input.value'));

const jiuwenRaw = attribute('openjiuwen.span.input', 'first_fields');
const jiuwenMessage = `trimBoth(${jiuwenRaw})`;
const jiuwenPrefixes = jiuwenUserMessagePrefixes.map(prefix => ({
  matches: `startsWith(${jiuwenMessage}, '${prefix}')`,
  body: `substring(${jiuwenMessage}, length('${prefix}') + 1)`,
}));
const jiuwenEnvelope = `multiIf(${jiuwenPrefixes.flatMap(p => [p.matches, p.body]).join(', ')}, ${jiuwenMessage})`;
// Older spans copied the native wrapper into input. A different input may itself be a pasted message.
const copiedJiuwenInput = `framework = 'jiuwen' AND NOT is_subagent
  AND (has_turns OR ${attributePresent('query')} IS NULL)
  AND ${attribute('input', 'first_fields')} = ${jiuwenRaw}
  AND (${jiuwenPrefixes.map(p => p.matches).join(' OR ')})`;

const nativeTaskInput = `multiIf(
  ${attribute('service.name')} = 'harbor' AND ${attributePresent('atif.schema_version')} IS NOT NULL
    AND (framework = 'opencode' OR ${text('gen_ai.agent.name','agent.name','witty.agent.name')} = 'opencode'),
    coalesce(${attributePresent('input.value')}, ${firstHarborPrompt}, 'OTel Session'),
  framework = 'xiaoo', ${firstXiaooPrompt},
  framework = 'jiuwen', coalesce(if(${attribute('type', jiuwenEnvelope)} = 'user input'
    AND JSONType(${jiuwenEnvelope}, 'content') = 'String', ${attributePresent('content', jiuwenEnvelope)}, NULL),
    ${attributePresent('openjiuwen.span.input', 'first_fields')}),
  NULL)`;

// Receipt order is not event order when an offline uploader replays live snapshots.
export const latestSpanSql = `argMax(span_json,tuple(
  if(position(span_json, '"agent_insight.session_turn":true') > 0
    OR position(span_json, '"agent_insight.session_root":true') > 0,
    tuple(toUInt64OrZero(JSONExtractString(span_json,'endTimeUnixNano')),
      JSONExtractString(span_json,'attributes','traceStatus') != 'running'),
    tuple(toUInt64(0), true)), sequence_id))`;

export const summarySpansSql = `SELECT toString(trace_id) AS trace_key, toString(span_id) AS span_key,
             ${latestSpanSql} AS latest
      FROM observation_spans
      WHERE project_id = {project:String}
        AND (toString(trace_id), receipt_id) IN (SELECT trace_id, receipt_id FROM published)
        AND (toString(trace_id), toString(span_id)) NOT IN (SELECT trace_id, span_id FROM deletions)
        AND toString(trace_id) NOT IN (SELECT trace_id FROM deletions WHERE span_id = '')
      GROUP BY trace_key, span_key`;

export function executionFactsSql(includeSubagents: boolean, lookup: 'indexOf' | 'indexOfAssumeSorted' = 'indexOf') {
  // On 24.8 a lambda capturing an array copies it once per span. Number the unique
  // keys first, then look up all parents together. Unknown keys get ranks > N.
  const parentIndices = (key: string) => lookup === 'indexOfAssumeSorted'
    ? `arrayMap(s -> indexOfAssumeSorted(span_keys,${key}),trace_spans)`
    : `arrayMap(i -> if(i > length(span_keys),toUInt32(0),i),
        arraySlice(arrayEnumerateDense(arrayConcat(span_keys,arrayMap(s -> ${key},trace_spans))),length(span_keys)+1))`;
  // One-element ranges gather indices[indices[i]] without capturing indices.
  // A missing parent (position zero) has an empty range and stays zero.
  const jump = lookup === 'indexOfAssumeSorted' ? 'arrayMap(i -> indices[i],indices)'
    : "arrayReduceInRanges('any',arrayMap(i -> tuple(toInt64(i),toUInt64(i!=0)),indices),indices)";
  return `WITH
    committed AS (
      ${summarySpansSql}
    ),
    spans AS (
      SELECT committed.trace_key AS trace_key, committed.span_key AS span_key, JSONExtractString(latest, 'parentSpanId') AS parent_key,
        toUInt64OrZero(JSONExtractString(latest, 'startTimeUnixNano')) AS start_ns,
        toUInt64OrNull(JSONExtractString(latest, 'endTimeUnixNano')) AS end_ns,
        JSONExtractString(latest, 'name') AS span_name,
        if(empty(ifNull(normalized.attributes_json, '')), JSONExtractRaw(latest, 'attributes'), normalized.attributes_json) AS attributes,
        (JSONType(attributes,'executionId') = 'String' OR JSONExtractString(attributes, 'kind') = 'agent'
          OR JSONExtractString(attributes, 'gen_ai.operation.name') IN ('invoke_agent','create_agent','execute_agent'))
          AND NOT ${jiuwenProcessAgentStepSql('attributes', 'span_name', 'parent_key')}
          AND NOT (
            parent_key != '' AND NOT JSONExtractBool(attributes, 'openjiuwen.trace.root')
            AND (JSONExtractString(attributes, 'openjiuwen.execution.subject.kind') = 'main_agent'
              OR (JSONExtractString(attributes, 'openjiuwen.execution.subject.id') != ''
                AND JSONHas(attributes, 'deepagent.task.iteration')))
          ) AS is_agent
      FROM committed LEFT ANY JOIN langfuse_summary_attributes AS normalized
        ON committed.trace_key=normalized.trace_key AND committed.span_key=normalized.span_key
    ),
    grouped AS (
      SELECT trace_key,
        arraySort(s -> s.1, groupArray(tuple(span_key, parent_key, start_ns, end_ns, span_name, attributes, is_agent))) AS trace_spans,
        min(start_ns) AS trace_start,
        argMin(span_key, tuple(NOT ${jiuwenNativeMainTurnSql('attributes')}, parent_key != '', parent_key != '' AND span_name != 'execution.started', start_ns, span_key)) AS root_key
      FROM spans GROUP BY trace_key
      HAVING countIf(NOT ${jiuwenHttpSpanSql('attributes', 'span_name')}) > 0
    ),
    paths AS (
      SELECT trace_key, trace_spans, trace_start, root_key,
        arrayFilter(s -> s.1 = root_key OR s.7,trace_spans) AS execution_spans,
        arrayFirst(s -> s.1 = root_key,trace_spans) AS root_span,
        ${jiuwenPrimaryReportsSql()} AS jiuwen_reports,
        arrayFilter(n -> notEmpty(n),arrayMap(r -> r.3,jiuwen_reports)) AS jiuwen_names,
        arrayMap(s -> s.1,trace_spans) AS span_keys,
        arrayFilter(s -> startsWith(s.5,'team.') AND isNotNull(s.4) AND JSONExtractBool(s.6,'agent_insight.jiuwen_team_completed'),trace_spans) AS team_candidates,
        if(empty(team_candidates),[],${parentIndices(`multiIf(startsWith(s.5,'team.') OR JSONExtractBool(s.6,'openjiuwen.trace.root'),'',
          empty(s.2),s.1,s.2)`)}) AS team_parents,
        arrayFold((indices, step) -> ${jump},
          range(if(empty(team_candidates),toUInt64(0),toUInt64(ceil(log2(length(trace_spans)))))),team_parents) AS team_roots,
        arraySort(s -> s.4,arrayFilter(s -> JSONExtractBool(s.6,'openjiuwen.trace.root') OR (empty(root_span.2)
          AND team_roots[${lookup}(span_keys,s.2)] = ${lookup}(span_keys,root_key)),team_candidates)) AS completed_teams,
        ${parentIndices('if(s.7 OR s.1=root_key,s.1,s.2)')} AS parent_indices,
        arrayFold((indices, step) -> ${jump},
          range(toUInt64(ceil(log2(length(trace_spans))))), parent_indices) AS owners,
        if(JSONExtractBool(root_span.6,'agent_insight.framework.intake'),
          arrayFilter(s -> s.2 = root_key AND JSONExtractBool(s.6,'agent_insight.framework.completed'), trace_spans), []) AS completions,
        arrayFilter(s -> JSONType(s.6,'agent_insight.framework.output') = 'String', trace_spans) AS reported_outputs,
        arrayMap(s -> tuple(${attribute('skill.name','s.6')}, ${subjectId('s.6')}, ${lookup}(span_keys,s.1)),
          arrayFilter(s -> ${jiuwenSkillLoaderSql('s.6')}, trace_spans)) AS trace_skill_loads,
        arrayMap(s -> ${subjectId('s.6')}, if(empty(trace_skill_loads),[],execution_spans)) AS execution_subjects,
        -- A team may have declared members before their execution spans arrive.
        arrayMap(s -> tuple(${subjectId('s.6')}, ifNull(${attributePresent('gen_ai.agent.id','s.6')},''),
          if(${jiuwenFrameworkSql('s.6')}, ${attribute('openjiuwen.execution.subject.kind','s.6')}, '')),
          if((length(execution_spans)>1 OR ${attribute('openjiuwen.execution.subject.kind','root_span.6')}='team_leader')
            AND arrayExists(load -> empty(load.2), trace_skill_loads), trace_spans, [])) AS skill_nodes
      FROM grouped
    ),
    -- The 24.8 legacy analyzer can drop member aliases if leader detection and alias lookup share a SELECT.
    skill_context AS (
      SELECT *,
        skill_nodes[${lookup}(span_keys,root_key)] AS skill_root,
        arrayDistinct(arrayMap(n -> n.1, arrayFilter(n -> n.3='team_leader' AND notEmpty(n.1),skill_nodes))) AS skill_leaders,
        if(notEmpty(skill_leaders), length(skill_leaders)=1 AND arrayExists(n -> n.3='team_member' AND notEmpty(n.1),skill_nodes),
          skill_root.3='main_agent' AND notEmpty(skill_root.1) AND arrayExists(n -> n.3='subagent',skill_nodes)) AS project_skills
      FROM paths
    ),
    skill_paths AS (
      SELECT *,
        arraySort(arrayDistinct(arrayMap(n -> tuple(n.2,n.1), arrayFilter(n -> notEmpty(n.1) AND notEmpty(n.2)
          AND (n.3='subagent' OR if(notEmpty(skill_leaders), n.3 IN ('team_member','team_leader'),
            n.3='main_agent' AND n.1=skill_root.1)), skill_nodes)))) AS skill_aliases,
        arrayMap(a -> a.1,skill_aliases) AS alias_keys,
        -- Only a unique runtime alias can replace a missing subject. Stop at the nearest such ancestor.
        arrayMap((n,i) -> if(notEmpty(n.1), n.1,
          if(project_skills AND i>0 AND alias_keys[i-1]!=n.2 AND alias_keys[i+1]!=n.2, skill_aliases[i].2, '')),
          skill_nodes, arrayMap(n -> ${lookup}(alias_keys,n.2),skill_nodes)) AS skill_subjects,
        arrayMap((id,i) -> if(notEmpty(id),toUInt64(i),parent_indices[i]),
          skill_subjects,arrayEnumerate(skill_subjects)) AS skill_parents,
        arrayFold((indices, step) -> ${jump},
          range(toUInt64(ceil(log2(greatest(length(skill_subjects),1))))), skill_parents) AS skill_ancestors,
        arrayMap(load -> tuple(load.1, if(notEmpty(skill_nodes), skill_subjects[skill_ancestors[load.3]],load.2),
          owners[load.3], empty(trace_spans[load.3].2)), trace_skill_loads) AS resolved_skill_loads,
        arrayMap(load -> tuple(load.1,
          if(notEmpty(load.2) AND (length(execution_subjects) > 1 OR notEmpty(execution_subjects[1])
              OR ${attribute('openjiuwen.execution.subject.kind','root_span.6')}='team_leader'),
            if(countEqual(execution_subjects, load.2) = 1, execution_spans[indexOf(execution_subjects, load.2)].1, ''),
            if(load.3 = 0 AND load.4 AND length(execution_spans) = 1, root_key, span_keys[load.3]))),
          resolved_skill_loads) AS skill_owners
      FROM skill_context
    ),
    owned AS (
      SELECT *, ${includeSubagents ? 'arrayJoin(execution_spans)' : 'root_span'} AS current_span, current_span.1 != root_key AS is_subagent,
        if(is_subagent, concat(trace_key,':',current_span.1),trace_key) AS execution_key,
        ${includeSubagents ? `if(is_subagent, arrayFilter((s, owner) -> owner = ${lookup}(span_keys,current_span.1),
          trace_spans,owners),trace_spans)` : 'trace_spans'} AS measured_spans,
        arrayFilter(s -> ${isModel('s.6')}, measured_spans) AS model_candidates,
        arrayFilter(s -> NOT JSONExtractBool(s.6,'agent_insight.model.aggregate'), model_candidates) AS direct_model_calls,
        if(empty(direct_model_calls), model_candidates, direct_model_calls) AS language_spans,
        arrayFilter(s -> ${isModel('s.6')} OR ${attribute('role','s.6')} IN ('user','assistant'), measured_spans) AS agent_messages,
        arrayFilter(s -> ${isTool('s.6')}, measured_spans) AS tool_spans,
        arrayFilter(load -> load.2 = current_span.1, skill_owners) AS skill_loads,
        intDiv(if(is_subagent,current_span.3,trace_start),1000000) AS timestamp_ms,
        current_span.6 AS attributes,
        root_span.6 AS root_attributes,
        if(NOT is_subagent AND JSONExtractBool(root_span.6,'agent_insight.session_root'),
          arraySort(s -> (s.3,s.1),arrayFilter(s -> s.2=root_key AND JSONExtractBool(s.6,'agent_insight.session_turn'),trace_spans)),
          []) AS session_turns
      FROM skill_paths
    ),
    timing AS (
      SELECT *,
        ${numeric('toolCallCount')} AS reported_tool_count,
        ${numeric('toolCallErrorCount')} AS reported_tool_errors,
        isNull(reported_tool_count) != isNull(reported_tool_errors)
          AND if(is_subagent,notEmpty(skill_loads),notEmpty(trace_skill_loads)) AS derive_tool_counts,
        notEmpty(session_turns) AS has_turns,
        arrayFold((a,s) -> tuple(greatest(a.1,ifNull(s.4,s.3)),
          a.2 + greatest(toInt128(0),toInt128(ifNull(s.4,s.3))-toInt128(greatest(a.1,s.3)))),
          session_turns,tuple(toUInt64(0),toInt128(0))) AS active_intervals,
        if(has_turns,session_turns[1].6,attributes) AS first_fields,
        if(has_turns,JSONExtractString(first_fields,'input'),NULL) AS session_input,
        if(has_turns,JSONExtractString(session_turns[-1].6,'output'),NULL) AS session_output,
        if(has_turns,session_turns[-1].6,attributes) AS final_fields,
        ${attribute('agent_insight.framework', 'root_attributes')} AS log_timing_framework,
        NOT is_subagent AND ${attribute('agent_insight.source', 'root_attributes')}='${logTraceSource}'
          AND log_timing_framework IN (${logTimingPolicies.map(policy => `'${policy.framework}'`).join(',')}) AS is_log_timing,
        if(is_log_timing,arrayMap(s -> ${runId},arrayFilter(s -> ${sameLoggedFramework} AND ${ignoredSource}
          AND notEmpty(${runId}),trace_spans)),[]) AS ignored_log_runs,
        is_log_timing AND arrayExists(s -> ${foreground} AND ${logPrompt},trace_spans) AS has_log_prompt,
        if(is_log_timing,${logDuration},${emptyTiming}) AS log_timing,
        NOT is_subagent AND (${harborOtlp('attributes')}) AND notEmpty(${attribute('atif.schema_version')})
          AND (${text('agent_insight.framework','agent.insight.framework','agent.framework','framework','gen_ai.agent.name')}='opencode'
            OR ${attribute('agent.name')}='opencode' OR current_span.5='opencode') AS legacy_harbor_opencode,
        NOT is_subagent AND (${harborOtlp('attributes')}) AND ${attribute('witty.agent.name')}='xiaoo' AS legacy_harbor_xiaoo,
        if(legacy_harbor_opencode OR legacy_harbor_xiaoo,
          coalesce(${sumKnown(legacyHarborModels, harborTokenUsage('s.6'))}, ${harborTokenUsage('attributes')}), NULL) AS harbor_tokens,
        coalesce(${number('inputTokens','gen_ai.usage.input_tokens')}, ${sumKnown(modelSpans,value('gen_ai.usage.input_tokens'))}) AS input_tokens,
        coalesce(${number('outputTokens','gen_ai.usage.output_tokens')}, ${sumKnown(modelSpans,value('gen_ai.usage.output_tokens'))}) AS output_tokens,
        if(arrayExists(s -> notEmpty(${attribute('langfuse.observation.type','s.6')}),language_spans),
          ${sumKnown(modelSpans,`coalesce(${value('gen_ai.usage.total_tokens')},
            if(${value('gen_ai.usage.input_tokens')} IS NULL AND ${value('gen_ai.usage.output_tokens')} IS NULL,NULL,
              coalesce(${value('gen_ai.usage.input_tokens')},0)+coalesce(${value('gen_ai.usage.output_tokens')},0)))`)},NULL) AS langfuse_tokens,
        coalesce(${number('cost','gen_ai.usage.cost')}, ${sumKnown(modelSpans,`coalesce(${value('cost')},${value('gen_ai.usage.cost')})`)}) AS total_cost,
        if(is_log_timing, if(log_timing.4 OR log_timing.2>0,
          toFloat64(log_timing.3 + if(log_timing.2>0, log_timing.2-log_timing.1, 0)) / 1000000, NULL),
          if(has_turns,toFloat64(active_intervals.2)/1000000,coalesce(${numeric('agent_insight.active_duration_ms')},
          if(NOT is_subagent AND notEmpty(completed_teams),greatest(0.,${elapsed('current_span.3','completed_teams[-1].4')}),NULL),
          ${spanDuration('current_span')}, ${numeric('latency')},
          if(NOT is_subagent AND NOT empty(completions),
            ${elapsed('current_span.3', 'completions[1].3')},NULL)))) AS latency_ms,
        if(is_log_timing,log_timing_framework,
          coalesce(${text('framework','agent_insight.framework','agent.framework')}, ${attributePresent('framework','root_attributes')})) AS framework,
        arrayDistinct(arrayFilter(x -> NOT empty(x), arrayMap(s -> ifNull(${selectString(...model)}, ''), language_spans))) AS derived_models,
        coalesce(nullIf(JSONExtractString(final_fields,'executionStatus'),''),JSONExtractString(final_fields,'execution_status')) AS reported_execution,
        coalesce(nullIf(JSONExtractString(final_fields,'traceStatus'),''),JSONExtractString(final_fields,'trace_status')) AS reported_trace,
        coalesce(${text('taskId', 'task_id', 'task.id', 'gen_ai.conversation.id')}, '') AS task_key
      FROM owned
    ),
    facts AS (
      SELECT trace_key, execution_key, if(is_subagent,current_span.1,NULL) AS span_key, timestamp_ms, task_key,
        current_span.5 AS span_name, is_subagent, length(measured_spans) AS span_count,
        framework, coalesce(${attributePresent('platform')},framework) AS platform,
        ${jiuwenPrimaryNameSql(text(...names),attributePresent('service.name'))} AS agent_name,
        ${text('subagentName')} AS subagent_name, ${text('subagentType')} AS subagent_type,
        coalesce(overlay.query_text,if(${copiedJiuwenInput},NULL,coalesce(session_input,${text('query','input')})),
          if(NOT is_subagent,${nativeTaskInput},
          coalesce(${attributePresent('input.value')},${firstPrompt('agent_messages',`coalesce(if(${attribute('role','s.6')}='user',
            ${attributePresent('content','s.6')},NULL),${selectString('input','input.value')})`)})),current_span.5) AS input_text,
        coalesce(overlay.final_result,session_output,${text('finalResult','output')},
          if(NOT is_subagent AND NOT empty(reported_outputs),
            ${attributePresent('agent_insight.framework.output','(arrayFirst(s -> s.3 = arrayMax(x -> x.3, reported_outputs), reported_outputs)).6')},
            if(is_subagent, coalesce(${attributePresent('output.value')},
              ${firstPrompt('agent_messages',`if(${attribute('role','s.6')}='user',NULL,${selectString('output','output.value','content')})`,true)}), NULL))) AS output_text,
        ${text('host.name', 'hostname', 'hostName', 'hostIp', 'host.ip', 'device.id', 'deviceId')} AS trace_host,
        ${text('traceUser','user','enduser.id')} AS trace_user,
        if(is_log_timing,'${logTraceSource}',${text('sourceKind','agent_insight.source')}) AS source_kind,
        if(${attribute('ownership')} = 'system' OR ${attribute('agentOwnership')} = 'system','system','user') AS ownership,
        multiIf(NOT is_subagent AND NOT empty(completions),'success',
          NOT is_subagent AND framework='opencode' AND root_span.2 != '','running',reported_execution='in_progress','running',
          reported_execution='completed','success',reported_execution IN ('failed','interrupted'),reported_execution,
          reported_trace IN ('running','timed_out','success','failed','interrupted'),reported_trace,
          ${attribute('otel.status_code','final_fields')}='ERROR','failed',
          NOT is_subagent AND notEmpty(completed_teams),if(JSONExtractString(completed_teams[-1].6,'otel.status_code')='ERROR','failed','success'),
          NOT is_subagent AND notEmpty(root_span.2) AND JSONExtractBool(attributes,'agent_insight.jiuwen_team_completed'),'running',
          current_span.4 IS NOT NULL OR JSONType(attributes,'executionId')='String','success','running') AS trace_status,
        multiIf(overlay.score >= 0.8,'passed',overlay.score < 0.8,'failed',overlay.state IN ('queued','running'),'evaluating','unscored') AS score_status,
        multiIf(ras.task_id != '' OR ${attribute('anomalyStatus')}='detected' OR ${attribute('anomaly')}='abnormal','abnormal',
          ${attribute('anomalyStatus')}='detecting','detecting','normal') AS anomaly,
        overlay.score AS answer_score, if(overlay.score IS NULL,NULL,overlay.score>=0.8) AS answer_correct,
        ${number('agent_insight.skill.score','skill_score','skillScore')} AS skill_score,
        coalesce(overlay.label,${attributePresent('label')}) AS label,
        coalesce(${text(...model)}, if(length(derived_models)=1, derived_models[1],NULL)) AS model_name,
        latency_ms, ${sumKnown(modelSpans,spanDuration('s'))} AS model_ms, ${sumKnown(toolSpans,spanDuration('s'))} AS tool_ms,
        input_tokens, output_tokens, coalesce(harbor_tokens, langfuse_tokens, ${number('tokens','gen_ai.usage.total_tokens')},
          if(input_tokens IS NULL AND output_tokens IS NULL,NULL,coalesce(input_tokens,0)+coalesce(output_tokens,0))) AS tokens,
        total_cost, coalesce(if(derive_tool_counts,NULL,reported_tool_count), toFloat64(length(${toolSpans}))) AS tool_count,
        coalesce(if(derive_tool_counts,NULL,reported_tool_errors),arrayCount(s -> ${attribute('otel.status_code','s.6')}='ERROR'
          OR ${attribute('status','s.6')}='error', ${toolSpans})) AS tool_error_count,
        coalesce(${numeric('llmCallCount')},toFloat64(length(${modelSpans}))) AS llm_count,
        if(notEmpty(current_span.2) AND ${jiuwenSkillLoaderSql('attributes')} AND ${lookup}(span_keys,current_span.2) = 0,
          [], arrayDistinct(arrayFilter(s -> NOT empty(trimBoth(s)),
          arrayConcat(JSONExtract(attributes,'skills','Array(String)'),[${attribute('skill.name')}],
            arrayMap(load -> load.1,skill_loads))))) AS skills,
        arrayDistinct(arrayFilter(s -> NOT empty(s),
          if(is_subagent, [ifNull(agent_name,'')],
            arrayMap(s -> ifNull(if(s.1=root_key,agent_name,${selectString(...names,'service.name')}),''),execution_spans)))) AS agents,
        arrayMap(s -> tuple(assumeNotNull(${selectString(...model)}),${spanDuration('s')},
          coalesce(${value('gen_ai.usage.input_tokens')},${value('inputTokens')}),
          coalesce(${value('gen_ai.usage.output_tokens')},${value('outputTokens')}),
          coalesce(${value('cost')},${value('gen_ai.usage.cost')})),arrayFilter(s -> ${selectString(...model)} IS NOT NULL, ${modelSpans})) AS models,
        arrayMap(s -> tuple(assumeNotNull(coalesce(${selectString('gen_ai.tool.name','toolName')},s.5)),
          ${spanDuration('s')},${attribute('otel.status_code','s.6')}='ERROR' OR ${attribute('status','s.6')}='error'),${toolSpans}) AS tools,
        ${text('faultType')} AS fault_type, ${text('faultSeverity')} AS fault_severity,
        if(JSONType(attributes,'faultRecovered') = 'Bool', JSONExtractBool(attributes,'faultRecovered'), NULL) AS fault_recovered,
        isNotNull(${attributePresent('query')}) AS langfuse_has_query,
        isNotNull(${attributePresent('finalResult')}) AS langfuse_has_answer,
        root_key AS root_span_id
      FROM timing
      LEFT ANY JOIN overlays AS overlay ON timing.execution_key=overlay.execution_id
      LEFT ANY JOIN ras_faults AS ras ON timing.task_key=ras.task_id
    )`;
}

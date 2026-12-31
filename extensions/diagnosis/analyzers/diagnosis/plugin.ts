import { belongsToExecution, reviewTeamSkills, teamSpanKey } from './team-skills';
import type { ResolveTeamSkill } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import type { TeamTraceProjection } from '../../../../packages/core/observation/interfaces/observation-relationships-service';
import { readCaseDiagnosisContext } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TraceDiagnosisAnalyzer, TraceDiagnosisPhase } from '../../../../packages/core/diagnosis/interfaces/trace-diagnosis-run-service';
import type { DiagnosisJson, DiagnosisOptions, DiagnosisPlugin, DiagnosisPluginDescriptor } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { DiagnosisSkillBaseline } from '../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import { executionSkillEvidence, jiuwenVersionLoads, recordedSkill } from '../../../../packages/core/diagnosis/interfaces/trace-skill-evidence';
import type { Artifacts, TraceSourceRef } from '../../../../packages/core/diagnosis/interfaces/diagnosis-report';
import { belongsToJiuwenAgent, isJiuwenSkillLoader, isJiuwenSkillTool, matchesJiuwenSkillLoad, type ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../../../packages/core/observation/interfaces/observation-browser-service';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { spanBundle } from './span-bundle';
import { linkTeamActions, optimizationFindings } from './plugin-findings';
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as DiagnosisJson;

async function diagnosisSkills(source: ReturnType<typeof spanBundle>, spans: ObservationSpan[], selected: string | undefined,
  resolve: (spans: ObservationSpan[]) => Promise<DiagnosisSkillBaseline[]>, dispatched?: DiagnosisSkillBaseline) {
  if (!spans.some(isJiuwenSkillTool)) {
    const skills = await resolve(spans);
    // An isolated device may omit Skill attributes. Only the trusted case snapshot can fill this gap.
    // Never use it to override a conflicting or explicitly unverified binding on the actual Trace.
    if (dispatched) {
      const conflict = spans.some(({ attributes: a }) => {
        const name = a['skill.name'] ?? a.skillName ?? a.skill;
        const version = a['skill.version'] ?? a.skillVersion;
        const digest = a['skill.digest'] ?? a['agent_insight.skill.digest'];
        return a['agent_insight.skill.binding_unverified'] === true || a['agent_insight.skill.owner_unresolved'] === true ||
          name !== undefined && name !== dispatched.name ||
          version !== undefined && String(version).replace(/^v/, '') !== String(dispatched.version) ||
          digest !== undefined && digest !== dispatched.digest ||
          a['agent_insight.skill.content_sha256'] !== undefined && !skills.some(skill => skill.digest === dispatched.digest);
      }) || skills.some(skill => skill.name !== dispatched.name || skill.version !== dispatched.version || skill.digest !== dispatched.digest);
      return conflict ? { skills: [], forCall: () => undefined, forFinding: () => undefined } : { skills: [dispatched], forCall: () => undefined, forFinding: () => dispatched };
    }
    return { skills, forCall: () => undefined, forFinding: () => skills.length === 1 ? skills[0] : undefined };
  }
  const agents = new Map(source.executions.map(({ execution }) => [execution.taskId, execution.id]));
  const executionIds = new Set(agents.keys());
  const byId = new Map(spans.map(span => [span.spanId, span]));
  const owner = source.executions.find(({ execution }) => selected
    ? execution.taskId === selected : execution.id === source.rootExecutionId);
  const agent = owner && byId.get(owner.execution.taskId);
  // The timeline can group orphans under the root. Only recorded links establish ownership.
  const children = new Map<string, ObservationSpan[]>();
  for (const span of spans) {
    if (!span.parentSpanId || agents.has(span.spanId)) continue;
    const siblings = children.get(span.parentSpanId) ?? [];
    siblings.push(span);
    children.set(span.parentSpanId, siblings);
  }
  const memberScopes = new Set<string>();
  const scopes = new Map<string, { ids: Set<string>; skill: DiagnosisSkillBaseline; contentSha256?: string }>();
  const cache = new Map<string, DiagnosisSkillBaseline | undefined>();
  async function capture(root: ObservationSpan, executionId: string) {
    const ids = new Set([root.spanId]);
    for (const id of ids) {
      for (const span of children.get(id) ?? []) {
        const loader = isJiuwenSkillLoader(span);
        if (belongsToJiuwenAgent(span, root, loader && !selected && agents.size === 1)) ids.add(span.spanId);
      }
    }
    const loads = jiuwenVersionLoads(root, byId, executionIds, ids);
    const evidence = executionSkillEvidence(root, loads);
    if (evidence) {
      const { skill, lookup } = evidence;
      const key = JSON.stringify(recordedSkill(lookup));
      if (!cache.has(key)) cache.set(key, (await resolve([lookup]))[0]);
      const baseline = cache.get(key);
      if (baseline?.digest && baseline.name === skill.name && baseline.version === skill.version &&
          (!skill.digest || baseline.digest === skill.digest)) {
        scopes.set(executionId, { ids, skill: baseline, contentSha256: skill.contentSha256 });
      }
    }
    return ids;
  }
  if (agent && owner && !isJiuwenSkillLoader(agent)) {
    const ids = await capture(agent, owner.execution.id);
    const subject = 'openjiuwen.execution.subject.id';
    const role = 'openjiuwen.execution.subject.kind';
    const leader = agent.attributes[subject];
    const team = agent.attributes['agentteam.team.id'];
    const memberIds = new Set<string>();
    const ambiguous = new Set<string>();
    if (agent.attributes[role] === 'team_leader' && typeof leader === 'string' && leader.trim()) {
      for (const id of agents.keys()) {
        const fields = byId.get(id)?.attributes;
        const member = fields?.[subject];
        if (fields?.[role] !== 'team_member' || typeof member !== 'string' || !member.trim() || member === leader) continue;
        if (memberIds.has(member)) ambiguous.add(member);
        memberIds.add(member);
      }
    }
    for (const [spanId, executionId] of agents) {
      const span = byId.get(spanId);
      if (!span?.parentSpanId || !ids.has(span.parentSpanId) || isJiuwenSkillTool(span)) continue;
      // Establish a separate evidence scope for each directly linked, unambiguous team member.
      // Never propagate the leader's Skill to an unversioned member or bind a mixed finding.
      const member = span.attributes[subject];
      const parent = span.attributes['openjiuwen.execution.subject.parent_id'];
      const memberTeam = span.attributes['agentteam.team.id'];
      if (span.attributes[role] === 'team_member' && typeof member === 'string' &&
          memberIds.has(member) && !ambiguous.has(member) && (parent == null || parent === leader) &&
          (memberTeam == null || team == null || memberTeam === team)) {
        await capture(span, executionId);
        memberScopes.add(executionId);
        continue;
      }
      const kind = span.attributes.kind ?? span.attributes['gen_ai.operation.name'];
      if ((kind === 'skill' || kind === 'execute_skill') && belongsToJiuwenAgent(span, agent, false) && recordedSkill(span)) {
        await capture(span, executionId);
      }
    }
  }
  function forFinding(sources: TraceSourceRef[][]) {
    const id = sources[0]?.[0]?.executionId;
    const scope = id && scopes.get(id);
    if (!scope) return;
    const observed = { ...scope.skill, contentSha256: scope.contentSha256 };
    if (sources.every(refs => refs.length && refs.every(ref => {
      if (ref.executionId !== id || !ref.spanId || !scope.ids.has(ref.spanId)) return false;
      const span = byId.get(ref.spanId);
      return span && (!isJiuwenSkillTool(span) || matchesJiuwenSkillLoad(span, observed));
    }))) return scope.skill;
  }
  const primary = owner && scopes.get(owner.execution.id);
  const skills = new Map<string, DiagnosisSkillBaseline>();
  for (const [id, scope] of scopes) {
    if (scope === primary || memberScopes.has(id)) {
      skills.set(JSON.stringify([scope.skill.name, scope.skill.version, scope.skill.digest]), scope.skill);
    }
  }
  // A rubric failure can target a skill only in its own execution and after a verified load.
  function forCall(event: ObservationSpan) {
    const owners = [...scopes].filter(([, scope]) => scope.ids.has(event.spanId));
    if (owners.length !== 1) return;
    const [executionId, scope] = owners[0];
    const loads = spans.filter(s => scope.ids.has(s.spanId) && isJiuwenSkillLoader(s));
    if (loads.length !== 1 || !loads[0].endTimeUnixNano ||
        (loads[0] !== event && BigInt(loads[0].endTimeUnixNano) > BigInt(event.startTimeUnixNano))) return;
    return forFinding([[{ executionId, spanId: event.spanId }]]);
  }
  return { skills: [...skills.values()], forFinding, forCall };
}

// Member span IDs are only unique within one trace. Scope them for the analyzer
// and keep the recorded IDs for links back to the original observations.
function linkedDiagnosisSpans(spans: ObservationSpan[], team: TeamTraceProjection) {
  const root = spans.find(s => !s.parentSpanId && s.attributes['openjiuwen.execution.subject.kind'] === 'team_leader');
  if (!root) return spans;
  const key = 'openjiuwen.execution.subject.id';
  const seen = new Set([root.traceId]);
  const members = team.members.flatMap(member => {
    const anchors = member.spans.filter(s => !s.parentSpanId);
    const agent = anchors[0];
    if (seen.has(member.traceId) || anchors.length !== 1 || !agent.attributes[key] ||
        agent.attributes['openjiuwen.execution.subject.kind'] !== 'team_member' ||
        member.spans.some(s => s.traceId !== member.traceId) ||
        new Set(member.spans.map(s => s.spanId)).size !== member.spans.length) {
      throw new ApplicationError({ code: 'TRACE_DIAGNOSIS_INPUT_INVALID', category: 'invalid-content',
        safeMessage: 'Invalid frozen member Trace.', retryable: false });
    }
    seen.add(member.traceId);
    return member.spans.map(s => ({ ...s, spanId: member.traceId + ':' + s.spanId,
      parentSpanId: s.parentSpanId ? member.traceId + ':' + s.parentSpanId : root.spanId,
      attributes: { ...s.attributes, 'agent_insight.native.trace_id': s.traceId, 'agent_insight.native.span_id': s.spanId } }));
  });
  return [...spans, ...members];
}

export function adaptTraceDiagnosisAnalyzer(analyzer: TraceDiagnosisAnalyzer, identify: ObservationExecutionProjection['identify'], resolveSkills?: (context: WorkspaceContext, spans: readonly ObservationSpan[]) => Promise<DiagnosisSkillBaseline[]>, resolveTeamSkill?: ResolveTeamSkill): DiagnosisPlugin {
  const digest=createHash('sha256').update(analyzer.digest);
  for(const name of ['index.ts','plugin.ts','span-bundle.ts','plugin-findings.ts','team-skills.ts'])digest.update(name).update(readFileSync(join(__dirname,name)));
  const descriptor:DiagnosisPluginDescriptor={protocolVersion:1,ref:analyzer.ref,digest:digest.digest('hex'),title:{zh:'故障诊断',en:'Fault diagnosis'},requiredEvidence:['trace'],requiresModel:true,
    optionsSchema:{type:'object',properties:{anchors:{type:'array',items:{type:'integer',minimum:0},maxItems:100}},additionalProperties:false},
    report:{type:'diagnosis-report',version:'2',renderer:'trace-diagnosis'}};
  return {descriptor,supportsSavedScan:true,
  async restoreLinks(result, read) {
    const { payload, type, version } = result.report;
    if (type !== descriptor.report.type || version !== descriptor.report.version ||
        !Array.isArray(payload?.teamSkills) || payload.teamActions !== undefined ||
        !result.findings.some(f => f.correctionGuidance)) return;
    const output = await read('output') as Artifacts['output'];
    const trajectory = await read('trajectory') as Artifacts['trajectory'];
    return linkTeamActions(result, optimizationFindings({ output, trajectory }));
  },
  async analyze(context,input,host){
    const traces = input.evidence.filter(source => (source.kind ?? (source.traceId ? 'trace' : 'artifact')) === 'trace');
    if(traces.length!==1||!traces[0].traceId)throw new ApplicationError({code:'TRACE_DIAGNOSIS_TRACE_REQUIRED',category:'invalid-input',safeMessage:'Select exactly one Trace.',retryable:false});
    const bundle=await host.readEvidence(traces[0]) as {format:string;version:number;traceId:string;spans:ObservationSpan[];team?:TeamTraceProjection};
    if(bundle.format!=='agent-insight.trace-bundle'||bundle.version!==2||!Array.isArray(bundle.spans)||!bundle.spans.length)throw new ApplicationError({code:'TRACE_DIAGNOSIS_INPUT_INVALID',category:'invalid-content',safeMessage:'Invalid frozen Trace.',retryable:false});
    let spans=bundle.spans;
    const selection=input.executionId?identify(input.executionId):undefined;
    if(input.executionId&&(!selection||selection.traceId!==bundle.traceId))throw new ApplicationError({code:'TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND',category:'not-found',safeMessage:'Execution not found.',retryable:false});
    if(selection?.spanId){const ids=new Set([selection.spanId]);for(let old=-1;old!==ids.size;){old=ids.size;for(const span of spans)if(span.parentSpanId&&ids.has(span.parentSpanId))ids.add(span.spanId);}spans=spans.filter(s=>ids.has(s.spanId));}
    if(!spans.length)throw new ApplicationError({code:'TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND',category:'not-found',safeMessage:'Execution not found.',retryable:false});
    const originalSpans = spans;
    if (!selection?.spanId && bundle.team?.members.length) spans = linkedDiagnosisSpans(spans, bundle.team);
    const source = spanBundle(bundle.traceId, spans);
    const evaluation = readCaseDiagnosisContext(input);
    const dispatched = evaluation?.traceId === bundle.traceId && evaluation.traceRevision && !selection?.spanId
      ? evaluation.skill : undefined;
    const { skills, forFinding } = await diagnosisSkills(source, spans, selection?.spanId,
      async candidates => await resolveSkills?.(context, candidates) ?? [], dispatched);
    let active='portrait';let lastPhase:TraceDiagnosisPhase='prepare';const titles={portrait:'Trace portrait',scan:'Anomaly analysis',review:'Root cause diagnosis'};
    // A team run can finish without a single observed Skill. Preserve its scope even then.
    const teamScope = !selection?.spanId && originalSpans.some(span =>
      !span.parentSpanId && span.attributes['openjiuwen.execution.subject.kind'] === 'team_leader');
    const details = (phase: TraceDiagnosisPhase): DiagnosisOptions => ({
      phase, anchors: input.options.anchors ?? [], executionId: input.executionId ?? bundle.traceId,
      ...(teamScope && { executionScope: 'team' }),
    });
    await host.publish({type:'stage',stageId:active,title:titles.portrait,state:'running',details:details('prepare')});
    const catalog=await analyzer.catalog();
    await host.publish({type:'artifact',stageId:active,key:'catalog',content:json(catalog),visibility:'progress',schema:{type:'trace-diagnosis-mode-catalog',version:'1'}});
    await host.publish({type:'artifact',stageId:active,key:'source',content:json(source),visibility:'progress'});
    const result=await analyzer.analyze(context,{traceId:bundle.traceId,spans,modelKey:input.modelKey,anchors:(input.options.anchors??[]) as number[],evaluation,savedScan:input.savedScan,
      async activity(event){await host.publish({type:'activity',stageId:active,message:event.message,details:json(event) as DiagnosisOptions});},
      async publish(phase,data){
        for(const [key,value] of Object.entries({...data.artifacts,...(data.nodes!==undefined&&{nodes:data.nodes}),...(data.candidates!==undefined&&{candidates:data.candidates})})){
          await host.publish({type:'artifact',stageId:active,key,content:json(value),visibility:['output','validation'].includes(key)?'final':'progress'});
        }
        const finish = phase !== lastPhase && (phase === 'profile' || phase === 'scan');
        await host.publish({type:'stage',stageId:active,title:titles[active as keyof typeof titles],state:finish?'completed':'running',details:details(phase)});
        if(finish){active=phase==='profile'?'scan':'review';await host.publish({type:'stage',stageId:active,title:titles[active as keyof typeof titles],state:'running',details:details(phase)});}
        lastPhase=phase;
      },
    });
    if(!result.artifacts.validation?.passed)throw new ApplicationError({code:'TRACE_DIAGNOSIS_OUTPUT_INVALID',category:'upstream-failure',safeMessage:'The diagnosis report did not pass verification.',retryable:false});
    await host.publish({type:'stage',stageId:active,title:titles[active as keyof typeof titles],state:'completed',details:details('verify')});
    const output=optimizationFindings(result.artifacts);
    const findings = output.findings.map(f => {
      const bound = output.eligibility[f.id] ? undefined : forFinding(f.sources);
      return { code: f.id, correctionGuidance: f.correctionGuidance, explanation: [f.summary, f.evidence, f.correctionGuidance].join('\n'), evidence: input.evidence,
        ...(bound?.digest && { skill: bound }) };
    });
    const teamSkills = selection?.spanId ? [] : await reviewTeamSkills({ context, spans: originalSpans, team: bundle.team,
      snapshot: readCaseDiagnosisContext(input), evidence: input.evidence, skills, findings, resolve: resolveTeamSkill });
    const modes=[...new Set(output.findings.map(f=>f.mode))];
    const root=spans.find(s=>!s.parentSpanId)||spans[0];
    return linkTeamActions({summary:`${findings.length} fault(s) confirmed.`,findings,skills,report:{...descriptor.report,sections:[{type:'metrics',title:'Diagnosis results',values:[{label:'Confirmed faults',value:findings.length}]}],payload:json({...(teamSkills.length && {teamSkills}),phase:'verify',anchors:input.options.anchors??[],summary:{modeNames:catalog,title:String(root.attributes.label||root.attributes.query||root.name).slice(0,240),findingCount:findings.length,modes,trace:{timestamp:new Date(Number(BigInt(root.startTimeUnixNano)/1000000n)).toISOString(),agent:String(root.attributes.agentName||root.name),platform:String(root.attributes.framework||root.attributes['agent_insight.framework']||'')}}}) as DiagnosisOptions}}, output);
  }};
}

/** Only diagnose the frozen, deterministic checks. Never invent an agent fault from an F1 deficit. */
export function createTeamEvidencePlugin(options: {
  identify: ObservationExecutionProjection['identify'];
  resolveSkills?: Parameters<typeof adaptTraceDiagnosisAnalyzer>[2];
  resolveTeamSkill?: ResolveTeamSkill;
}): DiagnosisPlugin {
  const descriptor: DiagnosisPluginDescriptor = {
    protocolVersion: 1, ref: { key: 'team-evidence', version: '1' },
    digest: createHash('sha256').update(readFileSync(join(__dirname, 'plugin.ts')))
      .update(readFileSync(join(__dirname, 'span-bundle.ts'))).update(readFileSync(join(__dirname, 'team-skills.ts'))).digest('hex'),
    title: { zh: '集群评分证据核对', en: 'Team scoring evidence review' },
    requiredEvidence: ['trace'], requiresModel: false,
    optionsSchema: { type: 'object', properties: {}, additionalProperties: false },
    report: { type: 'team-review', version: '1', renderer: 'generic' },
  };
  return { descriptor, async analyze(context, input, host) {
    const snapshot = readCaseDiagnosisContext(input);
    const trace = input.evidence[0];
    const invalid = () => new ApplicationError({ code: 'TRACE_DIAGNOSIS_INPUT_INVALID', category: 'invalid-content',
      safeMessage: 'Team review requires the selected scoring evidence and its frozen execution.', retryable: false });
    if (!snapshot?.results.length || input.evidence.length !== 1 || !trace?.traceId || trace.traceId !== snapshot.traceId ||
        snapshot.results.some(r => r.version !== '1.0.0' || !['preset-team-valid-ids', 'preset-team-checks'].includes(r.evaluator))) throw invalid();
    const bundle = await host.readEvidence(trace) as { format: string; version: number; traceId: string; spans: ObservationSpan[]; team?: TeamTraceProjection };
    if (bundle.format !== 'agent-insight.trace-bundle' || bundle.version !== 2 || bundle.traceId !== trace.traceId ||
        !Array.isArray(bundle.spans) || !bundle.spans.length) throw invalid();
    const selection = input.executionId && options.identify(input.executionId);
    if (!selection || selection.traceId !== trace.traceId || selection.spanId !== snapshot.executionSpanId) throw invalid();
    let spans = bundle.spans;
    if (selection.spanId) {
      const ids = new Set([selection.spanId]);
      const children = new Map<string, string[]>();
      for (const s of spans) if (s.parentSpanId) {
        const group = children.get(s.parentSpanId) ?? [];
        group.push(s.spanId);
        children.set(s.parentSpanId, group);
      }
      for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child);
      spans = spans.filter(s => ids.has(s.spanId));
    }
    if (!spans.length || new Set(spans.map(s => s.spanId)).size !== spans.length) throw invalid();
    const source = spanBundle(trace.traceId, spans);
    const resolve = async (candidates: ObservationSpan[]) => await options.resolveSkills?.(context, candidates) ?? [];
    const main = await diagnosisSkills(source, spans, selection.spanId, resolve);
    const skills = [...main.skills];
    const perTrace = new Map([[trace.traceId, main]]);
    const subjects = new Map<unknown, number>();
    const teamSpans = new Map<string, ObservationSpan>();
    const countSubjects = (rows: readonly ObservationSpan[]) => {
      for (const row of rows) {
        teamSpans.set(teamSpanKey(row), row);
        const who = row.attributes['openjiuwen.execution.subject.id'];
        if (who && (row.attributes['gen_ai.operation.name'] === 'invoke_agent' || row.attributes.kind === 'agent')) {
          subjects.set(who, (subjects.get(who) ?? 0) + 1);
        }
      }
    };
    countSubjects(spans);
    if (!selection.spanId && bundle.team && bundle.team.traceRevision === snapshot.traceRevision) {
      for (const member of bundle.team.members) {
        if (perTrace.has(member.traceId) || !member.spans.length || member.spans.some(s => s.traceId !== member.traceId) ||
            new Set(member.spans.map(s => s.spanId)).size !== member.spans.length) throw invalid();
        countSubjects(member.spans);
        const rows = [...member.spans];
        const scoped = await diagnosisSkills(spanBundle(member.traceId, rows), rows, undefined, resolve);
        perTrace.set(member.traceId, scoped);
        for (const skill of scoped.skills) {
          if (!skills.some(s => s.name === skill.name && s.version === skill.version && s.digest === skill.digest)) skills.push(skill);
        }
      }
    }
    const byId = new Map(spans.map(s => [s.spanId, s]));
    const rows: DiagnosisJson[][] = [];
    const findings: { code: string; explanation: string; evidence: typeof input.evidence; skill?: DiagnosisSkillBaseline }[] = [];
    const object = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
    const stage = { type: 'stage', stageId: 'review', title: 'Team scoring evidence' } as const;
    await host.publish({ ...stage, state: 'running' });
    for (const item of snapshot.results) {
      const score = item.humanScore ?? item.score;
      const data = item.evidence;
      const points = Array.isArray(data?.points) ? data.points : [];
      const record = (label: string, value: number | null, status: string, detail: string, skill?: DiagnosisSkillBaseline) => {
        rows.push([label, value, status, detail]);
        if (value !== null && value < 100) findings.push({
          code: 'TEAM_' + status + '_' + rows.length, explanation: label + ' · ' + (detail || status), evidence: input.evidence, ...(skill && { skill }),
        });
      };
      if (item.humanScore != null) {
        record(item.evaluator, score, 'MANUAL_REVIEW', item.humanReason || '');
      } else if (item.evaluator === 'preset-team-valid-ids') {
        const diff = object(object(object(points[0]).evidence).json);
        const info = data?.formatViolation ? '' :
          JSON.stringify({ missing: diff.missing, extra: diff.extra }).slice(0, 2048);
        record('F1', score, score === null ? 'MISSING_EVIDENCE' : data?.formatViolation ? 'INVALID_DELIVERY' :
          score === 100 ? 'PASS' : 'CHECK_DELIVERY', info);
      } else {
        for (const raw of points) {
          const point = object(raw);
          if (point.status === 'not_applicable' && point.score === null) {
            record(String(point.label ?? item.evaluator), null, 'NOT_APPLICABLE', '');
            continue;
          }
          const proof = object(object(point.evidence).json);
          const owner = proof.subjectId;
          const team = bundle.team;
          const member = !selection.spanId && team && team.traceRevision === snapshot.traceRevision &&
            proof.rootTraceId === trace.traceId && proof.teamRevision === team.revision
            ? team.members.find(m => m.traceId === proof.traceId && m.revision === proof.traceRevision) : undefined;
          const event = typeof proof.spanId === 'string' && (proof.traceId === trace.traceId ? byId.get(proof.spanId) :
            member?.spans.find(s => s.traceId === proof.traceId && s.spanId === proof.spanId));
          const check = object(proof.check);
          if (check.validIds) {
            const grade = typeof point.score === 'number' ? point.score : null;
            rows.push([String(point.label), grade, grade === null ? 'MISSING_EVIDENCE' : grade === 100 ? 'PASS' : 'CHECK_CALL',
              JSON.stringify({ expected: proof.expected, actual: proof.actual })]);
            continue;
          }
          const execution = event && typeof proof.executionSpanId === 'string' &&
            teamSpans.get(teamSpanKey(event, proof.executionSpanId));
          const verified = event && (proof.executionSpanId === undefined || execution &&
            (execution.attributes['gen_ai.operation.name'] === 'invoke_agent' || execution.attributes.kind === 'agent') &&
            belongsToExecution(event, execution, teamSpans)) && event.endTimeUnixNano && typeof owner === 'string' && owner &&
            (typeof check.skill === 'string' ? check.skill === event.attributes['skill.name'] :
              typeof check.tool === 'string' && check.tool === event.attributes['gen_ai.tool.name']) &&
            event.attributes['openjiuwen.execution.subject.id'] === owner && !event.attributes['agent_insight.skill.owner_unresolved'];
          const grade = typeof point.score === 'number' ? point.score : null;
          const target = verified && grade === 0 && subjects.get(owner) === 1 && !bundle.team?.incomplete
            ? perTrace.get(event.traceId)?.forCall(event) : undefined;
          record(String(point.label ?? item.evaluator), grade, !verified || grade === null ? 'MISSING_EVIDENCE' :
            grade === 100 ? 'PASS' : 'CHECK_CALL', verified ? owner + ' · ' + (member ? member.traceId + ' · ' : '') + event.spanId : 'No verified member event.', target);
        }
        if (!points.length) record(item.evaluator, score, 'MISSING_EVIDENCE', 'No checks available.');
      }
    }
    const teamSkills = selection.spanId ? [] : await reviewTeamSkills({ context, spans, team: bundle.team,
      snapshot, evidence: input.evidence, skills, findings, resolve: options.resolveTeamSkill });
    await host.publish({ ...stage, state: 'completed' });
    return { summary: 'Selected evaluations: ' + snapshot.results.length + '. Checks: ' + rows.length + '.',
      findings, skills, report: { ...descriptor.report, payload: { teamSkills: json(teamSkills) }, sections: [
        { type: 'table', title: 'Team checks', columns: ['Check', 'Score', 'Status', 'Evidence'], rows },
        { type: 'evidence', title: 'Trace', references: [trace] },
      ] } };
  } };
}

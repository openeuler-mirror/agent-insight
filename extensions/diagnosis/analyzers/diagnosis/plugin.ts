import { readCaseDiagnosisContext } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TraceDiagnosisAnalyzer, TraceDiagnosisPhase } from '../../../../packages/core/diagnosis/interfaces/trace-diagnosis-run-service';
import type { DiagnosisJson, DiagnosisOptions, DiagnosisPlugin, DiagnosisPluginDescriptor } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { DiagnosisSkillBaseline } from '../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import { executionSkillEvidence, jiuwenVersionLoads, recordedSkill } from '../../../../packages/core/diagnosis/interfaces/trace-skill-evidence';
import type { TraceSourceRef } from '../../../../packages/core/diagnosis/interfaces/diagnosis-report';
import { belongsToJiuwenAgent, isJiuwenSkillLoader, isJiuwenSkillTool, matchesJiuwenSkillLoad, type ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../../../packages/core/observation/interfaces/observation-browser-service';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { spanBundle } from './span-bundle';
import { optimizationFindings } from './plugin-findings';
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
      return conflict ? { skills: [], forFinding: () => undefined } : { skills: [dispatched], forFinding: () => dispatched };
    }
    return { skills, forFinding: () => skills.length === 1 ? skills[0] : undefined };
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
    for (const [spanId, executionId] of agents) {
      const span = byId.get(spanId);
      if (!span?.parentSpanId || !ids.has(span.parentSpanId) || isJiuwenSkillTool(span)) continue;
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
  return { skills: primary ? [primary.skill] : [], forFinding };
}

export function adaptTraceDiagnosisAnalyzer(analyzer: TraceDiagnosisAnalyzer, identify: ObservationExecutionProjection['identify'], resolveSkills?: (context: WorkspaceContext, spans: readonly ObservationSpan[]) => Promise<DiagnosisSkillBaseline[]>): DiagnosisPlugin {
  const digest=createHash('sha256').update(analyzer.digest);
  for(const name of ['index.ts','plugin.ts','span-bundle.ts','plugin-findings.ts'])digest.update(name).update(readFileSync(join(__dirname,name)));
  const descriptor:DiagnosisPluginDescriptor={protocolVersion:1,ref:analyzer.ref,digest:digest.digest('hex'),title:{zh:'故障诊断',en:'Fault diagnosis'},requiredEvidence:['trace'],requiresModel:true,
    optionsSchema:{type:'object',properties:{anchors:{type:'array',items:{type:'integer',minimum:0},maxItems:100}},additionalProperties:false},
    report:{type:'diagnosis-report',version:'2',renderer:'trace-diagnosis'}};
  return {descriptor,supportsSavedScan:true,async analyze(context,input,host){
    const traces = input.evidence.filter(source => (source.kind ?? (source.traceId ? 'trace' : 'artifact')) === 'trace');
    if(traces.length!==1||!traces[0].traceId)throw new ApplicationError({code:'TRACE_DIAGNOSIS_TRACE_REQUIRED',category:'invalid-input',safeMessage:'Select exactly one Trace.',retryable:false});
    const bundle=await host.readEvidence(traces[0]) as {format:string;version:number;traceId:string;spans:ObservationSpan[]};
    if(bundle.format!=='agent-insight.trace-bundle'||bundle.version!==2||!Array.isArray(bundle.spans)||!bundle.spans.length)throw new ApplicationError({code:'TRACE_DIAGNOSIS_INPUT_INVALID',category:'invalid-content',safeMessage:'Invalid frozen Trace.',retryable:false});
    let spans=bundle.spans;
    const selection=input.executionId?identify(input.executionId):undefined;
    if(input.executionId&&(!selection||selection.traceId!==bundle.traceId))throw new ApplicationError({code:'TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND',category:'not-found',safeMessage:'Execution not found.',retryable:false});
    if(selection?.spanId){const ids=new Set([selection.spanId]);for(let old=-1;old!==ids.size;){old=ids.size;for(const span of spans)if(span.parentSpanId&&ids.has(span.parentSpanId))ids.add(span.spanId);}spans=spans.filter(s=>ids.has(s.spanId));}
    if(!spans.length)throw new ApplicationError({code:'TRACE_DIAGNOSIS_EXECUTION_NOT_FOUND',category:'not-found',safeMessage:'Execution not found.',retryable:false});
    const source = spanBundle(bundle.traceId, spans);
    const evaluation = readCaseDiagnosisContext(input);
    const dispatched = evaluation?.traceId === bundle.traceId && evaluation.traceRevision && !selection?.spanId
      ? evaluation.skill : undefined;
    const { skills, forFinding } = await diagnosisSkills(source, spans, selection?.spanId,
      async candidates => await resolveSkills?.(context, candidates) ?? [], dispatched);
    let active='portrait';let lastPhase:TraceDiagnosisPhase='prepare';const titles={portrait:'Trace portrait',scan:'Anomaly analysis',review:'Root cause diagnosis'};
    const details=(phase:TraceDiagnosisPhase):DiagnosisOptions=>({phase,anchors:input.options.anchors??[],executionId:input.executionId??bundle.traceId});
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
    const modes=[...new Set(output.findings.map(f=>f.mode))];
    const root=spans.find(s=>!s.parentSpanId)||spans[0];
    return {summary:`${findings.length} fault(s) confirmed.`,findings,skills,report:{...descriptor.report,sections:[{type:'metrics',title:'Diagnosis results',values:[{label:'Confirmed faults',value:findings.length}]}],payload:json({phase:'verify',anchors:input.options.anchors??[],summary:{modeNames:catalog,title:String(root.attributes.label||root.attributes.query||root.name).slice(0,240),findingCount:findings.length,modes,trace:{timestamp:new Date(Number(BigInt(root.startTimeUnixNano)/1000000n)).toISOString(),agent:String(root.attributes.agentName||root.name),platform:String(root.attributes.framework||root.attributes['agent_insight.framework']||'')}}}) as DiagnosisOptions}};
  }};
}

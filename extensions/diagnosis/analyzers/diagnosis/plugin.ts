import { readCaseDiagnosisContext } from '../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TraceDiagnosisAnalyzer, TraceDiagnosisPhase } from '../../../../packages/core/diagnosis/interfaces/trace-diagnosis-run-service';
import type { DiagnosisJson, DiagnosisOptions, DiagnosisPlugin, DiagnosisPluginDescriptor } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { DiagnosisSkillBaseline } from '../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import type { TraceSourceRef } from '../../../../packages/core/diagnosis/interfaces/diagnosis-report';
import { belongsToJiuwenAgent, isFailedJiuwenSkillLoad, isJiuwenSkillLoader, isJiuwenSkillTool, matchesJiuwenSkillLoad, type ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import type { ObservationExecutionProjection } from '../../../../packages/core/observation/interfaces/observation-browser-service';
import { ApplicationError } from '../../../../packages/core/foundation/common/errors/runtime';
import { spanBundle } from './span-bundle';
import { optimizationFindings } from './plugin-findings';
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as DiagnosisJson;

function jiuwenSkillScope(source: ReturnType<typeof spanBundle>, spans: ObservationSpan[], selected?: string) {
  const calls = spans.filter(isJiuwenSkillTool);
  if (!calls.length) return;
  const owner = source.executions.find(({ execution }) => selected
    ? execution.taskId === selected : execution.id === source.rootExecutionId);
  const agent = spans.find(span => span.spanId === owner?.execution.taskId);
  // The timeline groups orphan events under the root. Only follow recorded parent links for attribution.
  const agents = new Map(source.executions.map(({ execution }) => [execution.taskId, execution.id]));
  const children = new Map<string, string[]>();
  for (const { spanId, parentSpanId } of spans) {
    if (!parentSpanId || agents.has(spanId)) continue;
    const siblings = children.get(parentSpanId) ?? [];
    siblings.push(spanId);
    children.set(parentSpanId, siblings);
  }
  const ids = new Set(agent && !isJiuwenSkillLoader(agent) ? [agent.spanId] : []);
  for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child);
  if (agent) {
    const single = !selected && agents.size === 1;
    for (const span of spans) {
      if (isJiuwenSkillLoader(span) && ids.has(span.spanId) && !belongsToJiuwenAgent(span, agent, single)) ids.delete(span.spanId);
    }
  }
  const loads = spans.filter(span => ids.has(span.spanId) && isJiuwenSkillLoader(span));
  const loaded = loads.filter(span => !isFailedJiuwenSkillLoad(span));
  // Verify the full body first. Every retry's digest is still checked against that resolved version below.
  const hasBody = (span: ObservationSpan) => span.attributes['agent_insight.skill.content_sha256'] !== undefined;
  const key = ({ attributes: a }: ObservationSpan) => {
    const raw = a['skill.version'] ?? a.skillVersion;
    const version = typeof raw === 'string' && /^v?\d+$/.test(raw) ? Number(raw.replace(/^v/, '')) : raw;
    return JSON.stringify([a['skill.name'] ?? a.skillName ?? a.skill, version]);
  };
  const withBody = new Set(loaded.filter(hasBody).map(key));
  const baselines = withBody.size ? loaded.filter(span => hasBody(span) || !withBody.has(key(span))) : loaded;
  const candidates = !agent || !ids.size || agent.attributes['agent_insight.skill.binding_unverified'] === true ||
    (loads.length && !loaded.length) ? [] : [agent, ...baselines];
  // An unresolved skill_tool remains visible as a tool but cannot support a Skill recommendation.
  const byId = new Map(calls.map(span => [span.spanId, span]));
  const versioned = (span: ObservationSpan) => (span.attributes['skill.version'] ?? span.attributes.skillVersion) != null;
  const contents = new Set(candidates.filter(versioned).map(span => span.attributes['agent_insight.skill.content_sha256']));
  function accepts(sources: TraceSourceRef[][], skill: DiagnosisSkillBaseline) {
    if (!candidates.length || contents.size > 1) return false;
    const [content] = contents;
    const observed = typeof content === 'string' ? { ...skill, contentSha256: content } : skill;
    // A failed retry may omit its version. Every successful load must have a confirmed baseline.
    if (!loaded.every(span => versioned(span) && matchesJiuwenSkillLoad(span, observed))) return false;
    return sources.every(refs => refs.length && refs.every(ref => {
      if (ref.executionId !== owner?.execution.id || !ref.spanId || !ids.has(ref.spanId)) return false;
      const load = byId.get(ref.spanId);
      return !load || matchesJiuwenSkillLoad(load, observed);
    }));
  }
  // A standalone Skill owns its own events. Only consider executions directly linked to this Agent.
  const independent = new Map<string, ObservationSpan>();
  for (const span of spans) {
    const executionId = agents.get(span.spanId);
    if (!executionId || !agent || !span.parentSpanId || !ids.has(span.parentSpanId)) continue;
    const kind = span.attributes.kind ?? span.attributes['gen_ai.operation.name'];
    if ((kind === 'skill' || kind === 'execute_skill') && !isJiuwenSkillTool(span) && belongsToJiuwenAgent(span, agent, false) &&
        span.attributes['agent_insight.skill.binding_unverified'] !== true && versioned(span)) {
      independent.set(executionId, span);
    }
  }
  function standalone(sources: TraceSourceRef[][]) {
    const id = sources[0]?.[0]?.executionId;
    if (!id || !independent.has(id) || !sources.every(refs => refs.length && refs.every(ref =>
      ref.executionId === id && ref.spanId && !byId.has(ref.spanId)))) return;
    return independent.get(id);
  }
  return { candidates, accepts, standalone };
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
    const scope = jiuwenSkillScope(source, spans, selection?.spanId);
    const skills=await resolveSkills?.(context,scope?.candidates ?? spans)??[];
    let active='portrait';let lastPhase:TraceDiagnosisPhase='prepare';const titles={portrait:'Trace portrait',scan:'Anomaly analysis',review:'Root cause diagnosis'};
    const details=(phase:TraceDiagnosisPhase):DiagnosisOptions=>({phase,anchors:input.options.anchors??[],executionId:input.executionId??bundle.traceId});
    await host.publish({type:'stage',stageId:active,title:titles.portrait,state:'running',details:details('prepare')});
    const catalog=await analyzer.catalog();
    await host.publish({type:'artifact',stageId:active,key:'catalog',content:json(catalog),visibility:'progress',schema:{type:'trace-diagnosis-mode-catalog',version:'1'}});
    await host.publish({type:'artifact',stageId:active,key:'source',content:json(source),visibility:'progress'});
    const result=await analyzer.analyze(context,{traceId:bundle.traceId,spans,modelKey:input.modelKey,anchors:(input.options.anchors??[]) as number[],evaluation:readCaseDiagnosisContext(input),savedScan:input.savedScan,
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
    const skill = skills.length === 1 && skills[0].digest ? skills[0] : undefined;
    const independent = new Map<ObservationSpan, DiagnosisSkillBaseline | undefined>();
    const findings = [];
    for (const f of output.findings) {
      let bound: DiagnosisSkillBaseline | undefined;
      if (!output.eligibility[f.id]) {
        const span = scope?.standalone(f.sources);
        if (span && resolveSkills) {
          if (!independent.has(span)) independent.set(span, (await resolveSkills(context, [span]))[0]);
          bound = independent.get(span);
        } else if (skill && (!scope || scope.accepts(f.sources, skill))) bound = skill;
      }
      findings.push({ code: f.id, explanation: [f.summary, f.evidence, f.correctionGuidance].join('\n'), evidence: input.evidence,
        ...(bound?.digest && { skill: bound }) });
    }
    const modes=[...new Set(output.findings.map(f=>f.mode))];
    const root=spans.find(s=>!s.parentSpanId)||spans[0];
    return {summary:`${findings.length} fault(s) confirmed.`,findings,skills,report:{...descriptor.report,sections:[{type:'metrics',title:'Diagnosis results',values:[{label:'Confirmed faults',value:findings.length}]}],payload:json({phase:'verify',anchors:input.options.anchors??[],summary:{modeNames:catalog,title:String(root.attributes.label||root.attributes.query||root.name).slice(0,240),findingCount:findings.length,modes,trace:{timestamp:new Date(Number(BigInt(root.startTimeUnixNano)/1000000n)).toISOString(),agent:String(root.attributes.agentName||root.name),platform:String(root.attributes.framework||root.attributes['agent_insight.framework']||'')}}}) as DiagnosisOptions}};
  }};
}

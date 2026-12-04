import type { AnalyticsSource } from './analytics';
import { projectQualityRows, toTrajectoryLite } from '../engine/quality-monitoring/trace-collector';
import type { QualityReportSource } from '../engine/quality-monitoring';
import type { QualityReportInput, DiagnosisLite, TrajectoryLite } from '../engine/quality-monitoring/types';
import type { SkillIssueRowLite } from '../engine/quality-monitoring/problem-summary';
import { MAX_TRACES } from '../engine/quality-monitoring/config';
import { prisma } from '../storage/prisma';

type Row=Record<string,unknown>;
function fail():never{throw Object.assign(new Error('Quality enrichment coverage unavailable'),{status:503});}
export async function coreQualitySource(source:AnalyticsSource,input:QualityReportInput):Promise<QualityReportSource> {
  const selected=source.findMany({where:{agentName:input.agent,isSubagent:false,timestamp:{gte:input.from,lte:input.to},...(input.filters?.skill?{skill:input.filters.skill}:{})},orderBy:{timestamp:'desc'},take:MAX_TRACES+1});
  const truncated=selected.length>MAX_TRACES;const rows=selected.slice(0,MAX_TRACES);
  const ids=new Set(rows.map(row=>row.id));
  const traceIds=source.items.filter(item=>item.projection.executions.some(row=>ids.has(row.id))).map(item=>item.trace_id);
  const trajectories=new Map<string,TrajectoryLite>();const diagnosesByTrace=new Map<string,DiagnosisLite>();const skillIssueRows:SkillIssueRowLite[]=[];
  for(let offset=0;offset<traceIds.length;offset+=200) {
    const value=await source.enrich(traceIds.slice(offset,offset+200));
    if(!Array.isArray(value.trajectories)||!Array.isArray(value.issues))fail();
    for(const raw of value.trajectories as Row[]) {
      if(typeof raw.executionId!=='string'||!ids.has(raw.executionId))continue;
      if(trajectories.has(raw.executionId))continue;
      const lite=toTrajectoryLite({trajectoryScore:typeof raw.trajectoryScore==='number'?raw.trajectoryScore:null,dimensionScoresJson:typeof raw.dimensionScoresJson==='string'?raw.dimensionScoresJson:null});
      if(lite)trajectories.set(raw.executionId,lite);
    }
    const issues=value.issues as (Omit<SkillIssueRowLite,'skillName'>&{skillName?:string|null;skillId?:string})[];
    const unnamed=[...new Set(issues.filter(row=>!row.skillName&&row.skillId).map(row=>row.skillId!))];
    const names=new Map<string,string>();
    if(unnamed.length) {
      const skills=await prisma.skill.findMany({where:{id:{in:unnamed},OR:[{user:source.username},{user:null}]},select:{id:true,name:true}});
      for(const skill of skills)names.set(skill.id,skill.name);
    }
    for(const raw of issues) {
      const skillName=raw.skillName||names.get(raw.skillId||'');
      if(raw.executionId&&ids.has(raw.executionId)&&skillName)skillIssueRows.push({...raw,skillName});
    }

  }
  try {
    const { latestPublishedFindings } = await import('../diagnosis/runs');
    const current = await latestPublishedFindings(source.username, [...ids], source.actor);
    const modules: Record<string, string> = { mem: 'memory', sense: 'reflection', judge: 'reflection', plan: 'planning', exec: 'action', tool: 'system' };
    const severity: Record<string, number> = { 高: 3, 中: 2, 低: 1 };
    for (const [executionId, findings] of current) {
      const finding = findings.toSorted((a, b) => (severity[b.level] ?? 0) - (severity[a.level] ?? 0))[0];
      if (!finding) {
        diagnosesByTrace.set(executionId, {});
        continue;
      }
      const [prefix] = finding.fm_type.split('.');
      diagnosesByTrace.set(executionId, { module: modules[prefix] || 'others', category: prefix === 'exec' ? 'agent_execution' : undefined,
        errorType: finding.fm_type, summary: finding.name, guidance: finding.fix.actions?.[0]?.action,
        confidence: typeof finding.confidence === 'number' ? finding.confidence : undefined });
    }
  } catch (error) {
    console.warn('[quality] fault diagnosis enrichment unavailable:', error);
  }
  await source.validate();
  return {collection:{traces:projectQualityRows(rows,trajectories),truncated},structuredErrors:source.items.flatMap(item=>item.projection.errors),skillIssueRows,diagnosesByTrace};
}

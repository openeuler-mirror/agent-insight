import { benchmarkFingerprint as fingerprint } from '../../packages/core/evaluation/application/benchmark';
import type { WorkspaceContext } from '../../packages/core/foundation/common/context/call-context';
import type { TransactionRunner } from '../../packages/core/foundation/storage/interfaces/transactional/session';
import { defineStatement } from '../../packages/core/foundation/storage/runtime/statements';
import { createSkillCatalogRecords } from '../../packages/core/optimization/adapters/skill-catalog-records';
import { createSkillGeneratorRecords } from '../../packages/core/optimization/adapters/skill-generator-records';
import { createSkillOptimizationSessionRecords } from '../../packages/core/optimization/adapters/skill-optimization-session-records';
import { initialGeneratorSettings } from '../../packages/core/optimization/application/skill-generator';
import type { GeneratorRecord } from '../../packages/core/optimization/interfaces/internal/skill-generator-records';
import type { StoredOptimizationSession } from '../../packages/core/optimization/interfaces/internal/skill-optimization-sessions';
import type { SkillFiles, SkillReference } from '../../packages/core/optimization/interfaces/skill-optimization-service';
import { filesDigest, skillFiles, skillName } from '../../packages/core/optimization/validation/skill-workspace-input';

type Head = { id: string; title: string; updatedAt: string };
type Version = { version: number; files: SkillFiles; changeLog: string | null; createdAt: string };
type Skill = { id: string; name: string; description: string; category: string; enabled: boolean; activeVersion: number;
  createdAt: string; updatedAt: string; versions: Version[] };
type Base = { id: string; name: string; version: number };
// The migration preserves the old serialized fields even though the application no longer serves these sessions.
type HistoricalWorkbench = Head & {
  files: SkillFiles; stage: 'empty' | 'ready' | 'busy'; source: 'management' | 'uploaded' | 'generated' | null;
  activeView: 'detail' | 'evaluation' | 'experiment' | 'optimization';
  generatorSessionId?: string; optSessionId?: string; base?: Base;
};
type Input =
  | { table: 'Skill'; value: Skill }
  | { table: 'PlaygroundSession'; value: Head & Pick<GeneratorRecord,'files'|'messages'> }
  | { table: 'SkillOptSession'; value: Head & Pick<StoredOptimizationSession,'messages'|'plan'> & { base: Base } }
  | { table: 'SkillWorkbenchSession'; value: HistoricalWorkbench };
type Receipt = { table: Input['table']; target: string; digest: string; skillName?: string; versions?: number[] };

const statement = (name: string, sql: string, utcParams?: number[]) =>
  defineStatement<'write',unknown[],never>('write', 'witty.workspace.' + name, sql, args => args, { utcParams });
const skillReceipt = statement('skill-receipt', 'INSERT INTO optimization_skill_write_receipts ' +
  '(project_id,workspace_id,owner_id,operation_key,request_digest,receipt_json) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING');
const readSkillReceipt = defineStatement<'read',unknown[],{request_digest: string}>('read','witty.workspace.skill-replay',
  'SELECT request_digest FROM optimization_skill_write_receipts WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND operation_key=$4', args => args);
const skillHead = statement('skill','INSERT INTO optimization_skills ' +
  '(project_id,workspace_id,owner_id,skill_id,name,description,category,origin,enabled,active_version,latest_version,created_at,updated_at) ' +
  'VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [12,13]);
const skillVersion = statement('version','INSERT INTO optimization_skill_versions ' +
  '(skill_id,version,content_digest,files_json,change_log,verification_status,created_at) VALUES($1,$2,$3,$4,$5,\'not_required\',$6)',[6]);
const generator = statement('generator','INSERT INTO optimization_generator_sessions ' +
  '(project_id,workspace_id,owner_id,session_id,operation_key,original_title,title,updated_at,content_json) ' +
  'VALUES($1,$2,$3,$4,$5,$6,$6,$7,$8) ON CONFLICT DO NOTHING',[7]);
const workbench = statement('workbench','INSERT INTO evaluation_workbench_sessions ' +
  '(project_id,workspace_id,owner_id,session_id,body_json,updated_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',[6]);
const readWorkbench = defineStatement<'read',string[],{body_json: string}>('read','witty.workspace.read-workbench',
  'SELECT body_json FROM evaluation_workbench_sessions WHERE project_id=$1 AND workspace_id=$2 AND owner_id=$3 AND session_id=$4', args => args);

export function workspaceHistory(runner: TransactionRunner<WorkspaceContext>, project: string) {
  const catalog = createSkillCatalogRecords(runner,project);
  const generators = createSkillGeneratorRecords(runner,project);
  const optimizations = createSkillOptimizationSessionRecords(runner);
  // Only resolve links to records just read back for the same owner.
  const confirmed = new Set<string>();
  const identity = (ctx: WorkspaceContext,id: string) => JSON.stringify([ctx.projectId,ctx.workspaceId,ctx.principalId,id]);
  const bases = new Map<string,SkillReference>();
  const baseKey = (ctx: WorkspaceContext,b: Base) => identity(ctx,JSON.stringify([b.id,b.name,b.version]));

  async function verify(ctx: WorkspaceContext, receipt: Receipt) {
    let saved: unknown;
    if (receipt.table === 'Skill') {
      const name = receipt.skillName!;
      const head = await catalog.getSkill(ctx,name);
      const versions = [];
      for (const version of receipt.versions!) {
        const row = await catalog.getVersion(ctx,name,version,true);
        if (row.skill.id !== receipt.target || !row.fileContents || row.skill.digest !== filesDigest(row.fileContents))
          throw Error('Historical private skill version differs');
        versions.push([version,row.fileContents]);
      }
      saved = [head.name,head.description,head.category,head.isUploaded,head.activeVersion,head.versions,versions];
    } else if (receipt.table === 'PlaygroundSession') saved = await generators.read(ctx,receipt.target);
    else if (receipt.table === 'SkillOptSession') saved = await optimizations.read(ctx,receipt.target);
    else {
      const [row] = await runner.read(ctx, db => db.query(readWorkbench, [ctx.projectId,ctx.workspaceId,ctx.principalId,receipt.target]));
      if (!row) throw Error('Historical workspace session missing');
      saved = JSON.parse(row.body_json);
    }
    if (fingerprint(saved) !== receipt.digest) throw Error('Historical workspace read-back differs');
  }

  async function apply(ctx: WorkspaceContext, item: Input): Promise<Receipt | undefined> {
    const scope = [ctx.projectId,ctx.workspaceId,ctx.principalId];
    const receipt: Receipt = { table: item.table,target:item.value.id,digest:'' };
    if (item.table === 'Skill') {
      const s = item.value;
      if (skillName(s.name) !== s.name) throw Error('Invalid private skill name');
      for (const v of s.versions) skillFiles(v.files);
      const request = fingerprint(s).slice(7);
      const key = [...scope,'witty:private-skill:' + s.id];
      await runner.transaction(ctx,async db => {
        const result = await db.execute(skillReceipt,[...key,request,JSON.stringify({name:s.name,version:s.activeVersion,isUploaded:s.enabled})]);
        if (!result.affectedRows) {
          if ((await db.query(readSkillReceipt,key))[0]?.request_digest !== request) throw Error('Existing skill receipt differs');
          return;
        }
        await db.execute(skillHead,[...scope,s.id,s.name,s.description,s.category,s.enabled?'uploaded':'generated',s.enabled,
          s.activeVersion,s.versions.at(-1)!.version,s.createdAt,s.updatedAt]);
        for (const v of s.versions)
          await db.execute(skillVersion,[s.id,v.version,filesDigest(v.files),JSON.stringify(v.files),v.changeLog,v.createdAt]);
      });
      receipt.skillName=s.name;
      receipt.versions=s.versions.map(v=>v.version);
      // The catalogue lists version summaries newest first.
      const summaries=[...s.versions].reverse().map(v=>({version:v.version,createdAt:v.createdAt,...(v.changeLog && {changeLog:v.changeLog})}));
      receipt.digest=fingerprint([s.name,s.description,s.category,s.enabled,s.activeVersion,summaries,s.versions.map(v=>[v.version,v.files])]);
    } else if (item.table === 'PlaygroundSession') {
      const row: GeneratorRecord = {...item.value,settings:initialGeneratorSettings(),attachments:[],runs:[]};
      receipt.digest=fingerprint(row);
      await runner.transaction(ctx,async db => { await db.execute(generator,[...scope,row.id,'witty:'+row.id,row.title,row.updatedAt,JSON.stringify(row)]); });
    } else if (item.table === 'SkillOptSession') {
      const {base,...values}=item.value;
      const reference=bases.get(baseKey(ctx,base));
      if (!reference) return;
      const row: StoredOptimizationSession = {...values,base:reference,skillName:base.name,baseVersion:base.version,
        revision:0,iterations:[],applied:{},draftSequence:0,opening:{fingerprint:fingerprint(values)}};
      receipt.digest=fingerprint(row);
      await optimizations.insert(ctx,row);
    } else {
      const {base,...values}=item.value;
      if ((base && !bases.has(baseKey(ctx,base))) || [values.generatorSessionId,values.optSessionId].some(
        id=>id && !confirmed.has(identity(ctx,id)))) return;
      const row={...values,skillName:base?.name ?? null,workVersion:base?.version ?? null,messages:[],tasks:[]};
      receipt.digest=fingerprint(row);
      await runner.transaction(ctx,async db => { await db.execute(workbench,[...scope,row.id,JSON.stringify(row),row.updatedAt]); });
    }
    await verify(ctx,receipt);
    confirmed.add(identity(ctx,receipt.target));
    if (item.table==='Skill') {
      for (const v of item.value.versions) {
        const id=item.value.id;
        bases.set(baseKey(ctx,{id,name:item.value.name,version:v.version}),{id,revision:String(v.version),digest:filesDigest(v.files)});
      }
    }
    return receipt;
  }
  return { apply,verify };
}

import { requireCoreExperimentContext } from '@/lib/storage-core/experiments';
import { readCoreDiagnosis, verifyCoreDiagnosisSource } from '@/lib/storage-core/diagnosis-consumer';
import { prismaRaw as prisma } from '@/lib/storage/prisma';
import { AGENT_DEBUG_GENERATOR } from '@/lib/diagnosis/core-run';
import { optimizationFindings } from '@/lib/diagnosis/optimization';
import type { Artifacts } from '@/lib/diagnosis/presentation';
import { loadSkillVersionSnapshot } from '@/lib/engine/skill-opt/version-snapshot';
import { contentHash, DiagnosisError, parseStored, type DiagnosisSkill } from './contracts';

export async function skillSnapshot(user: string, name: string, version: number) {
  const skill = await prisma.skill.findFirst({ where: { name, user } });
  if (!skill) throw new DiagnosisError('目标 Skill 不存在或不属于当前用户', 404);
  const row = await prisma.skillVersion.findUnique({ where: { skillId_version: { skillId: skill.id, version } } });
  if (!row) throw new DiagnosisError('Skill 基线版本不存在', 404);
  const files = loadSkillVersionSnapshot({ skillId: skill.id, version, row });
  const declared = row.files ? parseStored<unknown>(row.files, null) : [];
  if (!Array.isArray(declared) || declared.some(path => typeof path !== 'string')) throw new DiagnosisError('Skill 文件清单无法解析');
  if (declared.some(file => !(file in files) && file.toLowerCase() !== 'skill.md')) throw new DiagnosisError('Skill 文件不完整或超出读取限制，不能建立可靠基线');
  return { skill, files, contentHash: contentHash(files) };
}

export async function invokedSkills(user: string, execution: { invokedSkills?: string | null }) {
  const recorded = parseStored<unknown>(execution.invokedSkills ?? null, null);
  // An explicit empty invocation list takes precedence over configured Skill names.
  const names = Array.isArray(recorded) ? recorded : [];
  const skills: DiagnosisSkill[] = [];
  for (const item of names) {
    if (!item || typeof item.name !== 'string' || skills.some(skill => skill.name === item.name)) continue;
    const version = Number.isInteger(item.version) ? item.version : null;
    const baseline = version == null ? null : await skillSnapshot(user, item.name, version).catch(error => {
      if (error instanceof DiagnosisError) return null;
      throw error;
    });
    skills.push({ name: item.name, version, contentHash: baseline?.contentHash ?? null, files: baseline?.files ?? null });
  }
  return skills;
}

export async function importDiagnosis(user: string, name: string, input: { runId: string; findingIds: string[]; baseVersion: number; expectedContentHash: string; baselineVerified?: boolean; constraints: string }) {
  user = requireCoreExperimentContext().actor.username;
  const run = await loadOptimizationSource(user, input.runId, input.findingIds);
  const invoked = run.skills.find(item => item.name === name);
  if (!invoked) throw new DiagnosisError('本次执行未记录调用此 Skill，不能直接优化');
  if (invoked.version == null) throw new DiagnosisError('执行版本未记录，无法确定优化基线', 409);
  if (invoked.version !== input.baseVersion) throw new DiagnosisError('必须使用执行时 Skill 版本', 409);
  if (!invoked.contentHash) throw new DiagnosisError('执行快照缺少内容校验信息，无法可靠核验基线', 409);
  const base = await skillSnapshot(user, name, input.baseVersion);
  if (base.contentHash !== input.expectedContentHash || (invoked.contentHash && base.contentHash !== invoked.contentHash)) throw new DiagnosisError('Skill 基线已变化，请重新核验', 409);
  const { findings } = run;
  const key = contentHash({ user, runId: run.id, name, version: input.baseVersion, hash: base.contentHash, ids: findings.map(f => f.id).sort(), constraints: input.constraints });
  const id = `diagnosis-${key}`;
  const diagnosisRef = { type: 'diagnosis', reportVersion: run.reportVersion, id: run.id, inputHash: run.inputHash, findingIds: findings.map(f => f.id), experimentId: run.experimentId, caseId: run.caseId, baseContentHash: base.contentHash, baselineVerified: Boolean(input.baselineVerified), constraints: input.constraints };
  const refs = run.reportVersion === 2 && !run.experimentId
    ? [diagnosisRef, { type: 'trace', id: run.executionId, executionId: run.executionId }]
    : [diagnosisRef];
  const existing = await prisma.skillWorkbenchSession.findFirst({ where: { id, user } });
  if (existing) { await run.verifySource(); return { sessionId: existing.id }; }
  try {
    return await prisma.$transaction(async tx => {
      const opt = await tx.skillOptSession.create({ data: { id, user, skillName: name, baseVersion: input.baseVersion, title: '诊断优化计划', files: JSON.stringify(base.files) } });
      await tx.skillOptPlan.create({ data: {
        sessionId: opt.id, skillId: base.skill.id, baseVersion: input.baseVersion, status: 'draft', operatorMeta: JSON.stringify({ source: 'diagnosis', sourceRefs: refs }),
        items: { create: findings.map((finding, rank) => ({ rank, route: 'core', status: 'pending', title: finding.summary, rationale: `${finding.evidence}\n用户确认与 ${name} 有关。\n${input.constraints}`, severity: finding.severity, proposedEdit: finding.correctionGuidance, sourceIssueIds: '[]', sourceRefsJson: JSON.stringify([{ ...diagnosisRef, findingIds: [finding.id], finding }, ...refs.slice(1)]), sourcesBreakdown: JSON.stringify({ diagnosis: 1 }) })) },
      } });
      await run.verifySource();
      const workbench = await tx.skillWorkbenchSession.create({ data: { id, user, title: `${name} · 诊断优化`, skillName: name, workVersion: input.baseVersion, source: 'management', activeView: 'optimization', stage: 'ready', filesJson: JSON.stringify(base.files), optSessionId: opt.id } });
      await run.verifySource();
      return { sessionId: workbench.id };
    });
  } catch (error) {
    if (await prisma.skillWorkbenchSession.findFirst({ where: { id, user } })) { await run.verifySource(); return { sessionId: id }; }
    throw error;
  }
}

async function loadOptimizationSource(user: string, id: string, ids: string[]) {
  const { checkAccess, getRun, readArtifact, readRunInput, uuid } = await import('@/lib/diagnosis/runs');
  const current = uuid.test(id) ? await (async () => {
    try { return getRun(user, id); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return null;
    }
  })() : null;
  if (!current || current.evaluation) {
    const stored = await readCoreDiagnosis(id);
    if (stored.status !== 'done' || !stored.report || !stored.snapshot) {
      throw new DiagnosisError('诊断尚未完成或不可访问', 404);
    }
    const verifySource = () => verifyCoreDiagnosisSource(stored.id);
    await verifySource();
    if (stored.generator !== AGENT_DEBUG_GENERATOR || stored.report.schema !== 'agent-debug') {
      throw new DiagnosisError('该报告不支持当前操作，请重新运行故障诊断', 410);
    }
    const findings = selectedDiagnosisFindings(stored.report.artifacts, ids);
    return {
      id: stored.id, inputHash: stored.input_hash, experimentId: stored.experiment_id, caseId: stored.case_id,
      skills: stored.snapshot.skills, executionId: stored.execution_id, findings, verifySource,
      reportVersion: 2,
    };
  }

  const verifySource = () => checkAccess([current.executionId, current.rootId]);
  await verifySource();
  if (current.status !== 'done') throw new DiagnosisError('诊断尚未完成或不可访问', 404);
  const [input, trajectory, output] = await Promise.all([
    readRunInput(user, id), readArtifact(user, id, 'trajectory').then(JSON.parse),
    readArtifact(user, id, 'output').then(JSON.parse),
  ]);
  return {
    id, inputHash: current.inputHash ?? current.sourceHash, experimentId: null, caseId: null,
    skills: input.skills, executionId: current.executionId, findings: selectedDiagnosisFindings({ trajectory, output }, ids),
    verifySource, reportVersion: 2,
  };
}

function selectedDiagnosisFindings(artifacts: Artifacts, ids: string[]) {
  const { findings, eligibility } = optimizationFindings(artifacts);
  return [...new Set(ids)].map(findingId => {
    const finding = findings.find(item => item.id === findingId);
    if (!finding) throw new DiagnosisError('所选发现不属于该诊断报告');
    const reason = eligibility[findingId];
    if (reason) throw new DiagnosisError(reason);
    return finding;
  });
}

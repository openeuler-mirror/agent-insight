import { isTeamDiagnosis, teamFindingOwner, readCaseDiagnosisContext } from '../interfaces/case-diagnosis-context';
import type { DiagnosisRun, DiagnosisRunCapabilities } from '../interfaces/diagnosis-service';

export function diagnosisOptimizationEvidence(run: DiagnosisRun, sourceExperimentId = readCaseDiagnosisContext(run)?.experimentId) {
  const eligible = new Set(diagnosisRunCapabilities(run).skillOptimization.eligibleFindings);
  const findings = run.state === 'completed' ? run.findings ?? [] : [];
  return {
    findings: findings.map(finding => finding.explanation),
    recordedFindings: findings.flatMap((finding, index) => eligible.has(index) && finding.skill?.digest ?
      [{ index, explanation: finding.explanation, skill: finding.skill, code: finding.code, evidence: finding.evidence }] : []),
    ...(isTeamDiagnosis(run) && { requiresTeamRetest: true as const }),
    sourceExperimentId,
  };
}

/** Platform actions depend on bound evidence, never the report renderer or source page. */
export function diagnosisRunCapabilities(run: DiagnosisRun): DiagnosisRunCapabilities {
  const skills = [...(run.skills ?? []), ...(run.findings ?? []).flatMap(finding => finding.skill ? [finding.skill] : [])];
  const eligibleFindings = run.state === 'completed' ? (run.findings ?? []).flatMap((finding, index) =>
    finding.skill?.digest && finding.evidence.length && (!isTeamDiagnosis(run) || teamFindingOwner(run, index)) ? [index] : []) : [];
  const traces = [...new Set(run.evidence?.flatMap(evidence => evidence.traceId ? [evidence.traceId] : []) ?? [])];
  const executionId = run.protocol?.input.executionId ?? (traces.length === 1 ? traces[0] : undefined);
  const hasSkill = skills.some(skill => !!skill.digest);
  const reason = run.state !== 'completed' ? 'run-incomplete' : !hasSkill ? 'skill-unrecorded'
    : !eligibleFindings.length ? 'findings-unlinked' : undefined;
  return {
    skillOptimization: { available: eligibleFindings.length > 0, eligibleFindings, ...(reason && { reason }) },
    ...(executionId && { skillVerification: { executionId } }),
  };
}

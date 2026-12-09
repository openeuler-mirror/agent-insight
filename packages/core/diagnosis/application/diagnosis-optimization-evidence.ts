import type { DiagnosisRun } from '../interfaces/diagnosis-service';
import type { DiagnosisOptimizationEvidence } from '../interfaces/internal/trace-diagnostics';

export function diagnosisOptimizationEvidence(run: DiagnosisRun, sourceExperimentId = run.caseSnapshot?.experimentId): DiagnosisOptimizationEvidence {
  const findings = run.state === 'completed' ? run.findings ?? [] : [];
  return {
    findings: findings.map(finding => finding.explanation),
    recordedFindings: findings.flatMap((finding, index) => finding.skill?.digest ?
      [{ index, explanation: finding.explanation, skill: finding.skill, code: finding.code, evidence: finding.evidence }] : []),
    sourceExperimentId,
  };
}

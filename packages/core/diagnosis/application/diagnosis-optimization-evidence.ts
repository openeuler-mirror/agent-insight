import { readCaseDiagnosisContext } from '../interfaces/case-diagnosis-context';
import type { DiagnosisRun } from '../interfaces/diagnosis-service';

export function diagnosisOptimizationEvidence(run: DiagnosisRun, sourceExperimentId = readCaseDiagnosisContext(run)?.experimentId) {
  const findings = run.state === 'completed' ? run.findings ?? [] : [];
  return {
    findings: findings.map(finding => finding.explanation),
    recordedFindings: findings.flatMap((finding, index) => finding.skill?.digest ?
      [{ index, explanation: finding.explanation, skill: finding.skill, code: finding.code, evidence: finding.evidence }] : []),
    sourceExperimentId,
  };
}

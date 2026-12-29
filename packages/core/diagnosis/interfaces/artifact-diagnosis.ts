import type { CaseDiagnosisTarget } from './case-diagnosis-service';
export const artifactDiagnosisSchema = { type: 'diagnosis-artifact-bundle', version: '1' } as const;
export const triggerDescriptionFile = 'trigger-description.txt';
export interface ArtifactDiagnosisBundle {
  format: 'agent-insight.diagnosis-artifacts'; version: 1;
  task: Pick<CaseDiagnosisTarget, 'input' | 'actualOutput' | 'referenceOutput' | 'results'>;
  files: { id: string; name: string; digest: string; mediaType: string; content: string; truncated: boolean }[];
  omitted: { id: string; name: string; reason: 'unsupported-format' | 'size-limit' | 'invalid-text' }[];
}

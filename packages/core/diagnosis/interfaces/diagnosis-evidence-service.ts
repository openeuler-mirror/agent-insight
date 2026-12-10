import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { DiagnosisEvidence } from './diagnosis-service';
import type { DiagnosisPluginSubmission, DiagnosisSchemaRef } from './diagnosis-plugin-service';

/** Trusted readers authorize through the owning module before returning an immutable snapshot. */
export interface DiagnosisEvidenceReader {
  readonly kind: string;
  readonly schema: DiagnosisSchemaRef;
  read(context: WorkspaceContext, source: DiagnosisEvidence): Promise<unknown>;
}

export interface DiagnosisEvidenceAccess {
  prepare(context: WorkspaceContext, input: DiagnosisPluginSubmission, key: string): Promise<DiagnosisPluginSubmission>;
  read(context: WorkspaceContext, source: DiagnosisEvidence): Promise<unknown>;
}

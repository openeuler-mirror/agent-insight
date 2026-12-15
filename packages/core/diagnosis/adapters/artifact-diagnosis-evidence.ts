import type { ArtifactStore } from '../../foundation/storage';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ArtifactDiagnosisBundle } from '../interfaces/artifact-diagnosis';
import { artifactDiagnosisSchema } from '../interfaces/artifact-diagnosis';
import type { DiagnosisEvidenceReader } from '../interfaces/diagnosis-evidence-service';
import type { DiagnosisEvidence } from '../interfaces/diagnosis-service';
import { diagnosisError } from '../validation/diagnosis-input';
const maximumBytes = 512 * 1024;
const owner = (context: WorkspaceContext) => ({ projectId: context.projectId, workspaceId: context.workspaceId, principalId: context.principalId });
/** Frozen copies contain inline data only; no untrusted reference can grant access to another source. */
export function createArtifactDiagnosisEvidence(artifacts: ArtifactStore) {
  return {
    async freeze(context: WorkspaceContext, bundle: ArtifactDiagnosisBundle): Promise<DiagnosisEvidence> {
      const content = Buffer.from(JSON.stringify({ ...bundle, owner: owner(context) }));
      if (content.length > maximumBytes) throw diagnosisError('DIAGNOSIS_EVIDENCE_TOO_LARGE', 'payload-too-large', 'The artifact evidence snapshot exceeds its size limit.');
      const ref = await artifacts.put(context, (async function* () { yield content; })());
      return { kind: 'artifacts', schema: artifactDiagnosisSchema, role: 'primary', artifact: { id: ref.id, revision: ref.revision, digest: ref.digest, sizeBytes: ref.sizeBytes } };
    },
    reader: { kind: 'artifacts', schema: artifactDiagnosisSchema, async read(context, source) {
      const sizeBytes = source.artifact.sizeBytes;
      if (!Number.isSafeInteger(sizeBytes) || !sizeBytes || sizeBytes < 0 || sizeBytes > maximumBytes)
        throw diagnosisError('DIAGNOSIS_EVIDENCE_INVALID', 'invalid-content', 'A bounded artifact snapshot is required.');
      const parts: Uint8Array[] = []; let size = 0;
      for await (const part of await artifacts.read(context, { ...source.artifact, projectId: context.projectId, sizeBytes })) {
        size += part.length;
        if (size > sizeBytes) throw diagnosisError('DIAGNOSIS_EVIDENCE_INVALID', 'invalid-content', 'Artifact evidence size mismatch.');
        parts.push(part);
      }
      if (size !== sizeBytes) throw diagnosisError('DIAGNOSIS_EVIDENCE_INVALID', 'invalid-content', 'Artifact evidence is incomplete.');
      let value;
      try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))); }
      catch { throw diagnosisError('DIAGNOSIS_EVIDENCE_INVALID', 'invalid-content', 'Invalid artifact evidence snapshot.'); }
      const expected = owner(context);
      if (!value.owner || Object.entries(expected).some(([key, entry]) => value.owner[key] !== entry))
        throw diagnosisError('DIAGNOSIS_EVIDENCE_FORBIDDEN', 'forbidden', 'The artifact evidence is not available to this identity.');
      if (value.format !== 'agent-insight.diagnosis-artifacts' || value.version !== 1 || !value.task ||
          typeof value.task.input !== 'string' || typeof value.task.actualOutput !== 'string' ||
          !(value.task.referenceOutput === null || typeof value.task.referenceOutput === 'string') || !Array.isArray(value.task.results) ||
          !Array.isArray(value.files) || !value.files.length || !Array.isArray(value.omitted) || value.files.some((file: Record<string, unknown>) =>
            !file || ['id','name','digest','mediaType','content'].some(key => typeof file[key] !== 'string') || typeof file.truncated !== 'boolean'))
        throw diagnosisError('DIAGNOSIS_EVIDENCE_INVALID', 'invalid-content', 'Invalid artifact evidence content.');
      const { owner: _owner, ...bundle } = value;
      return bundle as ArtifactDiagnosisBundle;
    } } satisfies DiagnosisEvidenceReader,
  };
}

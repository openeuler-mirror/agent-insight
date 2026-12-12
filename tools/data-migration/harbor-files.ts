import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { WorkspaceContext } from '../../packages/core/foundation/common/context/call-context';
import type { ArtifactStore } from '../../packages/core/foundation/storage/interfaces/artifacts/store';
import { legacyId, type LegacyHarborExperiment } from '../../packages/core/evaluation/application/legacy-harbor-history';
import type { NativeBenchmarkRecords } from '../../packages/core/evaluation/interfaces/internal/benchmark-native-records';

type FileRow = { id: string; caseId: string; slot: 'submissions' | 'evidence'; path: string; kind: string | null;
  mediaType: string; name: string; sizeBytes: number; sha256: string };
export type ExpectedFile = { caseId: string; slot: FileRow['slot']; artifactId: string; sha256: string;
  name: string; mediaType: string; sizeBytes: number; kind?: string };
export class MissingLegacyFile extends Error {}

export async function attachHarborFiles(ctx: WorkspaceContext, store: ArtifactStore, experiment: LegacyHarborExperiment,
  files: readonly FileRow[], root = '/witty-artifacts'): Promise<ExpectedFile[]> {
  const cases = new Map(experiment.cases.map(c => [c.id, c]));
  const expected: ExpectedFile[] = [];
  for (const f of files) {
    const entry = cases.get(f.caseId);
    if (!entry || !['submissions','evidence'].includes(f.slot) || !/^sha256:[a-f0-9]{64}$/.test(f.sha256) ||
        !Number.isSafeInteger(f.sizeBytes) || f.sizeBytes < 0 || !f.path || f.path.split('/').some(s => !s || s === '.' || s === '..') ||
        !['benchmark-artifacts','benchmark-evaluation-artifacts','harbor'].includes(f.path.split('/')[0])) {
      throw new MissingLegacyFile('invalid-attachment-reference');
    }
    const run = legacyId('br-', experiment.id, entry.id, entry.runId ?? '');
    const descriptor = { artifactId: legacyId('ba-' + run + '-', experiment.id, entry.id, f.id), name: f.name,
      mediaType: f.mediaType, sizeBytes: f.sizeBytes, sha256: f.sha256, ...(f.kind && { kind: f.kind }) };
    let ref;
    try {
      const path = await realpath(resolve(root, f.path));
      if (!path.startsWith(root + sep)) throw new MissingLegacyFile('attachment-outside-source-directory');
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const st = await file.stat();
        if (!st.isFile() || st.size !== f.sizeBytes) throw new MissingLegacyFile('attachment-size-mismatch');
        async function* checked() {
          const h = createHash('sha256'); let size = 0;
          for await (const chunk of file.createReadStream({autoClose:false})) {
            size += chunk.length; h.update(chunk); yield chunk;
          }
          if (size !== f.sizeBytes || 'sha256:' + h.digest('hex') !== f.sha256)
            throw new MissingLegacyFile('attachment-checksum-mismatch');
        }
        ref = await store.put(ctx, checked());
      } finally { await file.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new MissingLegacyFile('attachment-file-not-found');
      throw error;
    }
    (entry[f.slot] ??= []).push({ descriptor, ref });
    expected.push({ caseId: entry.id, slot: f.slot, ...descriptor });
  }
  return expected;
}

export async function verifyHarborFiles(ctx: WorkspaceContext, records: NativeBenchmarkRecords, store: ArtifactStore,
  experimentId: string, expected: readonly ExpectedFile[]) {
  if (!expected.length) return;
  const cases = await records.listCases(ctx, experimentId);
  for (const { caseId, slot, ...wanted } of expected) {
    const file = cases.filter(c => c.result.caseId === caseId).flatMap(c =>
      slot === 'evidence' ? c.evaluationArtifacts : c.executionArtifacts).find(f => f.descriptor.artifactId === wanted.artifactId);
    if (!file?.ref || file.ref.digest !== wanted.sha256 || file.ref.sizeBytes !== wanted.sizeBytes ||
        Object.entries(wanted).some(([key,value]) => file.descriptor[key as keyof typeof wanted] !== value))
      throw Error('Historical attachment not linked to the expected case');
    const hash = createHash('sha256'); let size = 0;
    for await (const chunk of await store.read(ctx, file.ref)) { size += chunk.length; hash.update(chunk); }
    if (size !== wanted.sizeBytes || 'sha256:' + hash.digest('hex') !== wanted.sha256)
      throw Error('Historical attachment content differs');
  }
}

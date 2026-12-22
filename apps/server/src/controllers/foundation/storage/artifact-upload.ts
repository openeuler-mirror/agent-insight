import type { IncomingMessage, ServerResponse } from 'node:http';
import { ApplicationError } from '../../../../../../packages/core/foundation/common/errors/runtime';
import type { ArtifactStore } from '../../../../../../packages/core/foundation/storage/interfaces/artifacts/store';
import type { ArtifactUploadMetadata, ArtifactUploadTarget } from '../../../../../../packages/core/foundation/storage/interfaces/artifacts/upload';
import { persistArtifactUpload } from '../../../../../../packages/core/foundation/storage/runtime/artifact-upload';
import { json } from '../../../http/shared/project-request';
export interface ArtifactUploadAdmission {
  maximumBytes?(file: ArtifactUploadMetadata, credential?: string): number | undefined;
  prepare(input: { projectId: string; requestId: string; credential?: string; resourceId: string;
    file: ArtifactUploadMetadata; kind?: string }): Promise<ArtifactUploadTarget>;
}

const path = /^\/v1\/projects\/([A-Za-z0-9_-]{1,128})\/artifacts$/;
const invalid = () => new ApplicationError({ code: 'ARTIFACT_UPLOAD_INVALID', category: 'invalid-input',
  safeMessage: 'Provide a registered upload purpose, resource, and valid file metadata.', retryable: false });

export function createArtifactUploadController(store: ArtifactStore, admissions: ReadonlyMap<string, ArtifactUploadAdmission>, maxBytes: number) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, requestId: string) => {
    const route = path.exec(url.pathname);
    if (req.method !== 'POST' || !route) return false;

    const { authorization, 'content-type': mediaType, 'content-length': length, 'content-encoding': encoding,
      'x-artifact-purpose': purpose, 'x-artifact-resource': resourceId, 'x-artifact-name': name,
      'x-artifact-sha256': sha256, 'x-artifact-kind': kind } = req.headers;
    const sizeBytes = Number(length);
    const admission = typeof purpose === 'string' ? admissions.get(purpose) : undefined;
    if (!admission || typeof resourceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(resourceId) ||
        typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(name) ||
        name.split('/').some(part => !part || part === '.' || part === '..') ||
        typeof mediaType !== 'string' || mediaType.length > 128 || !/^[\w!#$&.+^_-]+\/[\w!#$&.+^_-]+$/.test(mediaType) ||
        typeof sha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(sha256) ||
        typeof length !== 'string' || !/^[1-9][0-9]*$/.test(length) || !Number.isSafeInteger(sizeBytes) ||
        (encoding !== undefined && encoding !== 'identity') ||
        (kind !== undefined && (typeof kind !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(kind)))) throw invalid();
    const file = { name, mediaType, sha256, sizeBytes };
    const credential = /^Bearer ([^\s]+)$/i.exec(authorization ?? '')?.[1];
    if (sizeBytes > (admission.maximumBytes?.(file, credential) ?? maxBytes)) {
      throw new ApplicationError({ code: 'ARTIFACT_UPLOAD_TOO_LARGE', category: 'payload-too-large',
        safeMessage: 'The artifact exceeds the accepted size.', retryable: false });
    }
    const target = await admission.prepare({ projectId: route[1], requestId, credential, resourceId, file, kind });
    json(res, 201, await persistArtifactUpload(store, target, file, req.iterator({ destroyOnReturn: false })));
    return true;
  };
}

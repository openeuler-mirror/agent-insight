import { randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'minio';
import type { ArtifactStore } from '../../../interfaces/artifacts/store';
import type { StorageRuntimeAdapter } from '../../../runtime';
import { artifactKey, stageContent, verifiedContent } from '../content';
import type { S3Configuration } from './config';

let warned = false;

// The SDK normally resumes by object key. Two writers of identical content share
// a key, but must never complete or abort each other's multipart upload.
class ArtifactClient extends Client {
  uploadId?: string;

  override async findUploadId() { return undefined; }

  override async initiateNewMultipartUpload(...args: Parameters<Client['initiateNewMultipartUpload']>) {
    this.uploadId = await super.initiateNewMultipartUpload(...args);
    return this.uploadId;
  }
}

function transport(secure: boolean, signal?: AbortSignal) {
  const protocol = secure ? https : http;
  // MinIO sends signed options. Keep connection and idle timeouts separate, including TLS negotiation.
  function request(options: http.RequestOptions | string | URL,
    callback?: http.RequestOptions | ((response: http.IncomingMessage) => void)) {
    if (typeof options !== 'object' || options instanceof URL || typeof callback !== 'function') {
      throw new Error('Invalid S3 request');
    }
    const req = protocol.request({ ...options, signal }, response => {
      // The SDK rejects retryable responses without consuming them when retries are disabled.
      if ([408, 429, 499, 500, 502, 503, 504, 520].includes(response.statusCode ?? 0)) response.resume();
      callback(response);
    });
    const expire = () => req.destroy(Object.assign(new Error('S3 timeout'), { code: 'ETIMEDOUT' }));
    const timer = setTimeout(expire, 5_000);
    const connected = () => clearTimeout(timer);
    req.once('socket', socket => {
      if (socket.connecting) socket.once(secure ? 'secureConnect' : 'connect', connected);
      else connected();
    });
    req.once('close', connected);
    req.setTimeout(60_000, expire);
    return req;
  }
  return { request };
}

async function ensureBucket(client: Client, bucket: string, region: string) {
  if (await client.bucketExists(bucket)) return;
  try {
    await client.makeBucket(bucket, region);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'BucketAlreadyOwnedByYou' && code !== 'BucketAlreadyExists') throw error;
    if (!await client.bucketExists(bucket)) throw error;
  }
}

function waitForCheck(pending: Promise<void>, signal?: AbortSignal) {
  if (!signal) return pending;
  return new Promise<void>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

const safeCodes = new Set(['NoSuchKey', 'NoSuchBucket', 'NotFound', 'AccessDenied', 'InvalidAccessKeyId',
  'SignatureDoesNotMatch', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'InvalidRegion', 'InvalidLocationConstraint',
  'XMinioStorageFull', 'NoSuchUpload', 'InvalidPart', 'InvalidPartOrder', 'EntityTooSmall', 'BadDigest',
  'SlowDown', 'ServiceUnavailable', 'MissingETag']);

async function remote<T>(operation: string, signal: AbortSignal | undefined, action: () => Promise<T>) {
  signal?.throwIfAborted();
  try {
    return await action();
  } catch (error) {
    signal?.throwIfAborted();
    // Provider messages can include an access key, signed headers or an untrusted response body.
    const code = (error as NodeJS.ErrnoException)?.code;
    const status = error instanceof Error && /Retryable HTTP status: (\d{3})$/.exec(error.message)?.[1];
    const detail = code && safeCodes.has(code) ? code : status ? `HTTP ${status}` : '';
    throw new Error(`S3 artifact ${operation} failed` + (detail ? ` (${detail})` : ''));
  }
}

export function createS3ArtifactStore(config: S3Configuration): StorageRuntimeAdapter<ArtifactStore> {
  const { bucket, verify, ...options } = config;
  if (options.useSSL && !verify && !warned) {
    warned = true;
    process.emitWarning('OBS_TLS_VERIFY disables server identity verification for the S3 artifact store.');
  }
  const agent = options.useSSL ? new https.Agent({ keepAlive: true, rejectUnauthorized: verify })
    : new http.Agent({ keepAlive: true });
  function client(signal?: AbortSignal) {
    return new ArtifactClient({ ...options, transportAgent: agent, transport: transport(options.useSSL, signal),
      retryOptions: { disableRetry: true } });
  }

  function startBucketCheck() {
    const controller = new AbortController();
    const pending = remote('bucket check', controller.signal,
      () => ensureBucket(client(controller.signal), bucket, options.region));
    return { controller, pending, waiters: 0, ready: false };
  }

  let bucketCheck: ReturnType<typeof startBucketCheck> | undefined;

  async function requireBucket(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const check = bucketCheck ??= startBucketCheck();
    if (check.ready) return check;
    check.waiters++;
    try {
      await waitForCheck(check.pending, signal);
      check.ready = true;
      return check;
    } finally {
      check.waiters--;
      // The shared request belongs to all waiting writers, including the first one.
      if (!check.ready && check.waiters === 0) {
        bucketCheck = undefined;
        check.controller.abort();
      }
    }
  }

  const store: ArtifactStore = {
    async put(context, content) {
      const { signal } = context;
      signal?.throwIfAborted();
      // The final object key depends on the digest of the complete, validated input.
      const path = join(tmpdir(), `insight-artifact-${randomUUID()}`);
      const file = await open(path, 'wx+', 0o600);
      try {
        const ref = await stageContent(context, content, file);
        const key = artifactKey(context, ref);
        const check = await requireBucket(signal);
        const s3 = client(signal);
        await remote('upload', signal, async () => {
          const stream = file.createReadStream({ start: 0, autoClose: false, signal });
          try {
            // The SDK pipes multipart input without forwarding errors from the source stream.
            const result = await Promise.race([
              new Promise<never>((_, reject) => stream.once('error', reject)),
              s3.putObject(bucket, key, stream, ref.sizeBytes),
            ]);
            if (!result.etag) throw Object.assign(new Error('Missing upload receipt'), { code: 'MissingETag' });
          } catch (error) {
            // A late failure from an older upload cannot invalidate a newer check.
            if ((error as NodeJS.ErrnoException)?.code === 'NoSuchBucket' && bucketCheck === check) {
              bucketCheck = undefined;
            }
            if (s3.uploadId) {
              // The original request may already be cancelled. Bound cleanup separately and preserve its error.
              await client(AbortSignal.timeout(5_000)).abortMultipartUpload(bucket, key, s3.uploadId).catch(() => {});
            }
            throw error;
          } finally {
            stream.destroy();
          }
        });
        return ref;
      } finally {
        try { await file.close(); } finally { await unlink(path); }
      }
    },
    async read(context, ref) {
      const key = artifactKey(context, ref);
      const { signal } = context;
      const stream = await remote('read', signal, () => client(signal).getObject(bucket, key));
      return verifiedContent(stream, ref);
    },
    async remove(context, ref) {
      const key = artifactKey(context, ref);
      const { signal } = context;
      await remote('remove', signal, () => client(signal).removeObject(bucket, key));
    },
  };
  return { store, async close() { agent.destroy(); } };
}

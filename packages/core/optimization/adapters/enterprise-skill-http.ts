import { readTextZip } from '../../foundation/common/archives/read-zip';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { CallContext } from '../../foundation/common/context/call-context';
import type { EnterpriseSkillSource } from '../interfaces/internal/enterprise-skill-source';
import { skillFiles, skillName } from '../validation/skill-workspace-input';

const unavailable = () => new ApplicationError({ code: 'OPTIMIZATION_ENTERPRISE_PROVIDER_FAILED', category: 'upstream-failure',
  safeMessage: 'The enterprise Skill provider returned an invalid response.', retryable: true });

function endpoint(value: string) {
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.hash) throw unavailable();
  return url;
}

export function createEnterpriseSkillHttp(options: { listUrl: string; downloadUrl: string; token?: string; archiveOrigins: readonly string[] }): EnterpriseSkillSource {
  const list = endpoint(options.listUrl);
  if (options.downloadUrl.split('{id}').length !== 2) throw new Error('Configure the enterprise Skill URL with one {id} placeholder.');
  const downloadOrigin = endpoint(options.downloadUrl.replace('{id}', '0')).origin;
  const allowed = new Set([list.origin, downloadOrigin, ...options.archiveOrigins.map(value => endpoint(value).origin)]);
  const authorization = options.token ? { Authorization: 'Bearer ' + options.token } : undefined;
  async function read(url: URL, max: number, context: CallContext, headers?: HeadersInit) {
    if (!allowed.has(url.origin)) throw unavailable();
    try {
      const timeout = AbortSignal.timeout(15_000);
      const result = await fetch(url, { redirect: 'error', headers, signal: context.signal ? AbortSignal.any([timeout, context.signal]) : timeout });
      if (!result.ok || !result.body || Number(result.headers.get('content-length')) > max) throw unavailable();
      const stream = result.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          const { value, done } = await stream.read();
          if (done) break;
          bytes += value.length;
          if (bytes > max) throw unavailable();
          chunks.push(value);
        }
      } finally {
        await stream.cancel().catch(() => undefined);
      }
      return Buffer.concat(chunks);
    } catch (error) {
      if (context.signal?.aborted) throw error;
      throw unavailable();
    }
  }
  async function readJson(url: URL, context: CallContext) {
    try {
      const response = JSON.parse((await read(url, 512 * 1024, context, authorization)).toString('utf8'));
      if (response?.code !== 200) throw unavailable();
      return response.data as unknown;
    } catch { throw unavailable(); }
  }
  return {
    async list(context) {
      const entries = await readJson(list, context);
      if (!Array.isArray(entries) || entries.length > 256) throw unavailable();
      return entries.map(entry => {
        if (typeof entry?.id !== 'number' || !Number.isSafeInteger(entry.id) || entry.id < 1 ||
          !(typeof entry.version === 'string' || Number.isSafeInteger(entry.version))) throw unavailable();
        return { id: String(entry.id), name: skillName(entry.name), version: String(entry.version).slice(0, 128) };
      });
    },
    async download(context, id) {
      const location = endpoint(options.downloadUrl.replace('{id}', encodeURIComponent(id)));
      if (location.origin !== downloadOrigin) throw unavailable();
      const response = await readJson(location, context);
      const uri = (response as { downloadUrl?: unknown } | null)?.downloadUrl;
      if (typeof uri !== 'string') throw unavailable();
      try {
        const parsed = readTextZip(await read(endpoint(uri), 8 * 1024 * 1024, context));
        const roots = [...parsed.keys()].filter(path => path === 'SKILL.md' || path.endsWith('/SKILL.md'));
        if (roots.length !== 1) throw unavailable();
        const folder = roots[0].slice(0, -'SKILL.md'.length);
        if (folder && [...parsed.keys()].some(path => !path.startsWith(folder))) throw unavailable();
        return skillFiles(Object.fromEntries([...parsed].map(([path, content]) => [path.slice(folder.length), content])));
      } catch { throw unavailable(); }
    },
  };
}

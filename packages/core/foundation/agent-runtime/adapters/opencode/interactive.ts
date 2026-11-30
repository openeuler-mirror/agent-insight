import { createHash } from 'node:crypto';
import { ApplicationError } from '../../../common/errors/runtime';
import type { InteractionReply } from '../../console-service';
import type { RuntimePrompt } from '../../interactive-service';
import type { ProviderDialog } from '../dialog-records';

type Row = Record<string, unknown>;
const object = (value: unknown): Row | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
const identifier = /^[A-Za-z0-9_-]{1,200}$/;
const upstream = () => new ApplicationError({ code: 'RUNTIME_INTERACTIVE_PROVIDER_FAILED', category: 'upstream-failure',
  safeMessage: 'The configured interactive OpenCode provider failed.', retryable: false });
const string = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export function createOpenCodeInteractiveProvider(input: { origin: string; username?: string; password: string }, transport = fetch) {
  const url = new URL(input.origin);
  if (url.protocol !== 'https:' && (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)) ||
      url.pathname !== '/' || url.username || url.password || url.search || url.hash || input.password.length < 24 ||
      input.username !== undefined && !/^[A-Za-z0-9_-]+$/.test(input.username)) {
    throw new Error('Configure an isolated HTTPS OpenCode server and a dedicated credential.');
  }
  const origin = url.origin;
  const id = createHash('sha256').update(origin).digest('hex');
  const authorization = 'Basic ' + Buffer.from((input.username ?? 'opencode') + ':' + input.password).toString('base64');

  async function request(path: string, body?: unknown, signal?: AbortSignal) {
    try {
      const headers = new Headers({ Authorization: authorization, Accept: 'application/json, text/event-stream' });
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      const response = await transport(origin + path, { method: body === undefined ? 'GET' : 'POST', headers,
        body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', cache: 'no-store',
        signal: signal ?? AbortSignal.timeout(10_000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw upstream();
      }
      return response;
    } catch { throw upstream(); }
  }

  async function json(response: Response): Promise<unknown> {
    if (!response.body) throw upstream();
    const stream = response.body.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const { value, done } = await stream.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1024 * 1024) throw upstream();
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { throw upstream(); }
    finally { await stream.cancel().catch(() => {}); stream.releaseLock(); }
  }

  async function* events(response: Response) {
    if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) throw upstream();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    try {
      let frames = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        pending += decoder.decode(value, { stream: true });
        if (pending.length > 512 * 1024) throw upstream();
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const line of lines) if (line.startsWith('data:')) {
          if (++frames > 10_000) throw upstream();
          const row = object(JSON.parse(line.slice(5)));
          if (row) yield object(row.payload) ?? row;
        }
      }
    } catch { throw upstream(); }
    finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }

  function promptEvent(type: unknown, data: Row): RuntimePrompt | undefined {
    const requestId = string(data.id, 200);
    if (!identifier.test(requestId)) return;
    if (type === 'permission.asked' || type === 'permission.updated') {
      const category = data.permission ?? data.type;
      if (category !== 'read') return { event: 'permission', data: { requestId, title: 'Restricted tool request' } };
      const list = Array.isArray(data.patterns) ? data.patterns : Array.isArray(data.pattern) ? data.pattern : [];
      return { event: 'permission', data: { requestId, title: string(data.title ?? category, 400), pattern: list.slice(0, 8).map(item => string(item, 512)) } };
    }
    if (type !== 'question.asked' || !Array.isArray(data.questions)) return;
    const questions = data.questions.slice(0, 32).flatMap(value => {
      const item = object(value);
      if (!item || !string(item.question, 4096)) return [];
      return [{ question: string(item.question, 4096), custom: item.custom === true,
        options: Array.isArray(item.options) ? item.options.slice(0, 64).flatMap(option => {
          const label = string(object(option)?.label, 512);
          return label ? [{ label }] : [];
        }) : undefined }];
    });
    if (!questions.length) return;
    return { event: 'question', data: { requestId, questions } };
  }

  return {
    id,
    async run(prompt: string, signal: AbortSignal, onDialog: (session: string, event: RuntimePrompt) => Promise<void>) {
      const opened = object(await json(await request('/session', { title: 'Agent Insight isolated interaction',
        permission: [{ permission: '*', pattern: '*', action: 'deny' }, { permission: 'question', pattern: '*', action: 'allow' },
          { permission: 'read', pattern: '*', action: 'ask' }],
      }, signal)));
      if (typeof opened?.id !== 'string' || !identifier.test(opened.id)) throw upstream();
      const session = opened.id;
      let completed = false;
      try {
        const stream = await request('/event', undefined, signal);
        try {
          await (await request('/session/' + session + '/prompt_async', { parts: [{ type: 'text', text: prompt }] }, signal)).body?.cancel();
          for await (const event of events(stream)) {
            const properties = object(event.properties);
            if (properties?.sessionID !== session) continue;
            if (event.type === 'session.error') throw upstream();
            const waiting = promptEvent(event.type, properties);
            if (waiting) {
              if (waiting.event === 'permission' && (properties.permission ?? properties.type) !== 'read') {
                await this.reply({ provider: id, session, request: waiting.data.requestId, kind: 'permission' },
                  { requestId: waiting.data.requestId, scope: { kind: 'agent-stream', streamId: '' }, kind: 'permission', reply: 'reject' });
              } else await onDialog(session, waiting);
            }
            if (event.type === 'session.idle' || event.type === 'session.status' && object(properties.status)?.type === 'idle') {
              const messages = await json(await request('/session/' + session + '/message', undefined, signal));
              if (!Array.isArray(messages)) throw upstream();
              const reply = messages.slice().reverse().map(object).find(item => object(item?.info)?.role === 'assistant');
              const text = Array.isArray(reply?.parts) ? reply.parts.flatMap(part => {
                const item = object(part);
                return item?.type === 'text' && typeof item.text === 'string' ? [item.text] : [];
              }).join('') : '';
              if (!text.trim() || Buffer.byteLength(text) > 64 * 1024) throw upstream();
              completed = true;
              return { text, session };
            }
          }
        } finally { if (!stream.body?.locked) await stream.body?.cancel().catch(() => {}); }
        throw upstream();
      } finally {
        if (!completed) await request('/session/' + session + '/abort', {}).then(reply => reply.body?.cancel()).catch(() => {});
      }
    },
    async reply(dialog: ProviderDialog, answer: InteractionReply) {
      if (dialog.provider !== id || !identifier.test(dialog.session) || !identifier.test(dialog.request) || dialog.kind !== answer.kind) throw upstream();
      if (answer.kind === 'permission') {
        await (await request('/session/' + dialog.session + '/permissions/' + dialog.request, { response: answer.reply })).body?.cancel();
        return;
      }
      const resolved = answer.reply?.length;
      const choices = answer.reply && typeof answer.reply[0] === 'string' ? [answer.reply] : answer.reply;
      await (await request('/question/' + dialog.request + (resolved ? '/reply' : '/reject'), resolved ? { answers: choices } : {})).body?.cancel();
    },
  };
}

export type OpenCodeInteractiveProvider = ReturnType<typeof createOpenCodeInteractiveProvider>;

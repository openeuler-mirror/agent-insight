import { requestToast } from './toast';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

type Sink = {
  reset(id: string): void;
  push(chunk: { channel: 'llm_reasoning' | 'llm_output'; session: string; message: string; part: string; text: string; snapshot?: boolean }): void;
};

/**
 * Share identities with both collector subscriptions. A one-use title bridges
 * session.created arriving before create() returns the authoritative ID.
 */
export function internalJudges() {
  const ids = new Set<string>();
  const pending = new Set<string>();
  function remember(id: string) {
    ids.add(id);
    if (ids.size > 1024) ids.delete(ids.values().next().value!);
  }
  function excludes(input: any) {
    const data = input?.properties ?? input?.data ?? input;
    const id = data?.sessionID ?? data?.part?.sessionID ?? data?.info?.sessionID ??
      data?.info?.id ?? input?.sessionID ?? input?.session?.id ?? input?.session?.sessionID;
    if (!id) return false;
    if (input?.type === 'session.created' && pending.delete(data.info?.title ?? data.title)) remember(id);
    return ids.has(id);
  }
  async function create(open: (title: string) => Promise<{ id?: string } | undefined>) {
    const title = 'insight-ras-judge-' + randomUUID();
    pending.add(title);
    try {
      const id = (await open(title))?.id;
      if (!id) throw Error('JUDGE_SESSION_FAILED');
      remember(id);
      return id;
    } finally { pending.delete(title); }
  }
  return { excludes, create };
}

/** Accept only assistant parts anchored to the current step. Unknown deltas, tool arguments and judge sessions never enter detection. */
export function openCodeTerminal(context: any, native: boolean, sink: Sink, judges = internalJudges()) {
  const api = native ? context.session : context.client.session;
  type Channel = 'llm_reasoning' | 'llm_output';
  const active = new Map<string, { message: string; parts: Map<string, Channel> }>();
  const models = new Map<string, { providerID: string; id: string }>();
  const waiting = new Map<string, (ok: boolean) => void>();
  // An interruption event may settle the waiter before the RPC returns. Keep the
  // one-shot permission to steer separately so the next call can still revoke it.
  const pendingSteers = new Set<string>();
  const seen = new Set<string>();
  const directory = native ? context.location.directory : context.directory;
  function boundary(id: string) {
    active.delete(id);
    sink.reset(id);
  }
  /** Install the model after refresh, which can invalidate the previous policy and clear cached models. */
  function rememberModel(id: string, providerID?: string, modelID?: string) {
    models.delete(id);
    if (!providerID || !modelID) return;
    models.set(id, { providerID, id: modelID });
    if (models.size > 64) models.delete(models.keys().next().value!);
  }
  /** Retire the previous call before awaiting a policy refresh for the next one. */
  function event(input: any, refresh?: () => Promise<void>) {
    const { type } = input;
    const d = native ? input.data : input.properties;
    const p = d?.part;
    const id = d?.sessionID ?? p?.sessionID ?? d?.info?.sessionID;
    if (!id || judges.excludes(input)) return;
    if (native && input.location?.directory && resolve(input.location.directory) !== resolve(directory)) return;
    if (input.id) {
      if (seen.has(input.id)) return;
      seen.add(input.id);
      if (seen.size > 4096) seen.delete(seen.values().next().value!);
    }
    if (!native && type === 'message.updated' && d.info?.role === 'assistant') {
      rememberModel(id, d.info.providerID, d.info.modelID);
    }
    if (type === 'session.execution.started' || type === 'session.step.started' || p?.type === 'step-start' ||
        type === 'session.deleted') {
      pendingSteers.delete(id);
      waiting.get(id)?.(false);
      boundary(id);
      if (type === 'session.execution.started') return;
      if (type === 'session.deleted') { models.delete(id); return; }
      const message = native ? d.assistantMessageID : p.messageID;
      const begin = () => {
        if (native) rememberModel(id, d.model?.providerID, d.model?.id);
        if (message && active.size < 64 && d.agent !== 'ras-judge') active.set(id, { message, parts: new Map() });
      };
      return refresh ? refresh().then(begin) : begin();
    }
    if (type === 'session.idle' || type === 'session.error' ||
        /^session\.execution\.(interrupted|succeeded|failed)$/.test(type)) {
      models.delete(id);
      // V1 emits MessageAbortedError before idle. Only idle confirms readiness to accept steering.
      if (native || type !== 'session.error' || d.error?.name !== 'MessageAbortedError') {
        waiting.get(id)?.(native ? type === 'session.execution.interrupted' : type === 'session.idle');
      }
      boundary(id);
      return;
    }
    if (/^session\.(step\.(ended|failed)|tool\.(input.started|called))$/.test(type) ||
        p?.type === 'tool' || p?.type === 'step-finish' || (type === 'message.updated' && d.info?.time?.completed)) {
      boundary(id);
      return;
    }
    const step = active.get(id);
    if (!step) return;
    const message = step.message;
    if (native) {
      if (d.assistantMessageID !== message || !Number.isInteger(d.ordinal) || typeof d.delta !== 'string') return;
      if (type !== 'session.reasoning.delta' && type !== 'session.text.delta') return;
      const channel = type === 'session.text.delta' ? 'llm_output' : 'llm_reasoning';
      sink.push({ channel, session: id, message, part: [message, type.split('.')[1], d.ordinal].join(':'), text: d.delta });
    } else if (type === 'message.part.updated' && p?.messageID === message && p.id &&
        (p.type === 'reasoning' || p.type === 'text') && !p.synthetic && !p.ignored) {
      if (p.time?.end) { step.parts.delete(p.id); return; }
      if (!step.parts.has(p.id) && step.parts.size >= 128) return;
      const channel = p.type === 'text' ? 'llm_output' : 'llm_reasoning';
      step.parts.set(p.id, channel);
      if (p.text) sink.push({ channel, session: id, message, part: p.id, text: p.text, snapshot: true });
    } else if (type === 'message.part.delta' && d.messageID === message && d.field === 'text') {
      const channel = step.parts.get(d.partID);
      if (channel && typeof d.delta === 'string') sink.push({ channel, session: id, message, part: d.partID, text: d.delta });
    }
  }

  /** Resolve the live agent after OpenCode finishes loading plugins and user definitions.
   * Omit the model when the judge has its own selection or the session model is unknown.
   */
  async function judge(text: string, signal: AbortSignal, session: string) {
    const catalog = native ? await context.agent.list({}, { signal }) : await context.client.app.agents({ signal });
    const definition = catalog.data?.find((agent: any) => (native ? agent.id : agent.name) === 'ras-judge');
    if (!definition) throw Error('RAS_JUDGE_UNAVAILABLE');
    signal.throwIfAborted();
    const model = definition.model ? undefined : models.get(session);
    const id = await judges.create(async title => native ? api.create({ agent: 'ras-judge', title, ...(model && { model }) }, { signal })
      : (await api.create({ body: { title }, signal })).data);
    const stop = () => { void interrupt(id).catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      let response;
      if (native) {
        await api.prompt({ sessionID: id, text }, { signal });
        await api.wait({ sessionID: id }, { signal });
        const messages = await api.context({ sessionID: id }, { signal });
        response = messages.filter((m: any) => m.type === 'assistant').at(-1)?.content;
      } else {
        const result = await api.prompt({ path: { id }, body: { agent: 'ras-judge',
          ...(model && { model: { providerID: model.providerID, modelID: model.id } }), parts: [{ type: 'text', text }] }, signal });
        response = result.data?.parts;
      }
      return response?.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('') || '';
    } finally { signal.removeEventListener('abort', stop); }
  }
  async function interrupt(id: string) {
    return native ? (await api.interrupt({ sessionID: id, resume: false })).interrupted === true :
      (await api.abort({ path: { id } })).data === true;
  }
  async function notify(message: string, session: string) {
    if (native && !context.tui?.showToast) return requestToast(session, message);
    const tui = native ? context.tui : context.client.tui;
    if (!tui?.showToast) return false;
    const body = { title: 'Agent Insight RAS', message, variant: 'warning', duration: 10000 };
    const result = await tui.showToast(native ? body : { body });
    return !result?.error && result?.data !== false;
  }
  /** Require both a positive RPC response and the matching terminal event. */
  async function stop(id: string) {
    if (waiting.has(id)) return false;
    let timer: ReturnType<typeof setTimeout>;
    const done = new Promise<boolean>(resolve => {
      waiting.set(id, resolve);
      timer = setTimeout(() => resolve(false), 6000);
    });
    pendingSteers.add(id);
    let confirmed = false;
    try {
      confirmed = await interrupt(id) && await done;
      return confirmed;
    } finally {
      clearTimeout(timer!);
      waiting.delete(id);
      if (!confirmed) pendingSteers.delete(id);
    }
  }
  /** Consume permission synchronously with dispatch, even if the newer step has already ended. */
  async function steer(id: string, text: string) {
    if (!pendingSteers.delete(id)) return false;
    if (native) return !!(await api.prompt({ sessionID: id, text, resume: true }))?.id;
    const result = await api.promptAsync({ path: { id }, body: { parts: [{ type: 'text', text }] } });
    return !result.error && result.response?.ok === true;
  }
  return { event, judge, notify, stop, steer, invalidate() { active.clear(); models.clear(); pendingSteers.clear(); } };
}

import { resolve } from 'node:path';

type Sink = {
  reset(id: string): void;
  push(chunk: { session: string; message: string; part: string; text: string; snapshot?: boolean }): void;
};

/** Translate only reasoning parts. Unknown deltas, tool arguments and judge sessions never enter detection. */
export function openCodeTerminal(context: any, native: boolean, sink: Sink) {
  const api = native ? context.session : context.client.session;
  const judges = new Set<string>();
  const parts = new Map<string, { message: string; part: string }>();
  const waiting = new Map<string, (ok: boolean) => void>();
  const seen = new Set<string>();
  const active = new Set<string>();
  const directory = native ? context.location.directory : context.directory;
  function boundary(id: string) {
    parts.delete(id);
    sink.reset(id);
  }
  function event(input: any) {
    const { type } = input;
    const d = native ? input.data : input.properties;
    const p = d?.part;
    const id = d?.sessionID ?? p?.sessionID ?? d?.info?.sessionID;
    if (!id || judges.has(id)) return;
    if (native && input.location?.directory && resolve(input.location.directory) !== resolve(directory)) return;
    if (input.id) {
      if (seen.has(input.id)) return;
      seen.add(input.id);
      if (seen.size > 4096) seen.delete(seen.values().next().value!);
    }
    if (type === 'session.idle' || type === 'session.error' || type === 'session.deleted' ||
        /^session\.execution\.(interrupted|succeeded|failed)$/.test(type)) {
      // V1 emits MessageAbortedError before idle. Only idle confirms readiness to accept steering.
      if (native || type !== 'session.error' || d.error?.name !== 'MessageAbortedError') {
        waiting.get(id)?.(native ? type === 'session.execution.interrupted' : type === 'session.idle');
      }
      active.delete(id);
      boundary(id);
      return;
    }
    if (type === 'session.step.started' || p?.type === 'step-start') {
      waiting.get(id)?.(false);
      boundary(id);
      if (active.size < 64 && d.agent !== 'ras-judge') active.add(id);
      return;
    }
    if (/^session\.(step\.(ended|failed)|tool\.(input.started|called))$/.test(type) ||
        p?.type === 'tool' || p?.type === 'step-finish' || (type === 'message.updated' && d.info?.time?.completed)) {
      active.delete(id);
      boundary(id);
      return;
    }
    if (native && type === 'session.reasoning.delta' && active.has(id) && d.assistantMessageID && Number.isInteger(d.ordinal)) {
      sink.push({ session: id, message: d.assistantMessageID, part: String(d.ordinal), text: d.delta });
    } else if (!native && type === 'message.part.updated' && p?.type === 'reasoning' && p.id && p.messageID) {
      if (p.time?.end) { boundary(id); return; }
      if (!parts.has(id) && parts.size >= 64) return;
      parts.set(id, { message: p.messageID, part: p.id });
      if (p.text) sink.push({ session: id, message: p.messageID, part: p.id, text: p.text, snapshot: true });
    } else if (type === 'message.part.delta' && d.field === 'text') {
      const item = parts.get(id);
      if (item && item.part === d.partID && item.message === d.messageID) sink.push({ session: id, ...item, text: d.delta });
    }
  }

  /** Use the configured hidden judge. Cancel its session when the source attempt expires. */
  async function judge(text: string, signal: AbortSignal) {
    const title = 'insight-ras-judge';
    const created = native ? await api.create({ agent: 'ras-judge', title }, { signal })
      : (await api.create({ body: { title }, signal })).data;
    const id = created?.id;
    if (!id) throw Error('JUDGE_SESSION_FAILED');
    judges.add(id);
    if (judges.size > 256) judges.delete(judges.values().next().value!);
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
        const result = await api.prompt({ path: { id }, body: { agent: 'ras-judge', parts: [{ type: 'text', text }] }, signal });
        response = result.data?.parts;
      }
      return response?.filter((p: any) => p.type === 'text').map((p: any) => p.text).join('') || '';
    } finally { signal.removeEventListener('abort', stop); }
  }
  async function interrupt(id: string) {
    return native ? (await api.interrupt({ sessionID: id, resume: false })).interrupted === true :
      (await api.abort({ path: { id } })).data === true;
  }
  async function notify(message: string) {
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
    try { return await interrupt(id) && await done; }
    finally { clearTimeout(timer!); waiting.delete(id); }
  }
  async function steer(id: string, text: string) {
    if (native) return !!(await api.prompt({ sessionID: id, text, resume: true }))?.id;
    const result = await api.promptAsync({ path: { id }, body: { parts: [{ type: 'text', text }] } });
    return !result.error && result.response?.ok === true;
  }
  return { event, judge, notify, stop, steer };
}

/**
 * Bridge OpenCode v2 plugin hooks to the per-trial agent-hook/v1 hook service.
 *
 * Mapping (main session only: the session of the first prompt):
 *   tool  execute.before -> tool.before     error{message}: the call throws before it runs; the model reads the message
 *   tool  execute.after  -> tool.after      replace{text}: the text-only result content becomes the replacement
 *   session context      -> model.feedback  each tool result in the outgoing model request, once, by exact fingerprint
 *   session http.response / retry -> provider.error / provider.retry
 *
 * OpenCode wraps a thrown error as {"error":{"message":...}} for the model; the context
 * hook exposes the message itself, so applied and feedback fingerprints are of the same text.
 *
 * Failure rule (agent-hook/v1): when the service cannot be used, the call goes on
 * unchanged and the failure is appended to reliability-bridge-errors.jsonl.
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";

// The hook service publishes its address here during Agent configure; tests point it elsewhere.
const DISCOVERY = process.env.RELIABILITY_HOOK_DISCOVERY ?? "/tmp/reliability-hook.json";
const DEFAULT_LOGS = "/logs/agent";
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

type Call = { tool?: string | null; callID?: string | null };
type Service = { endpoint?: string; token?: string; logs: string; reason?: string };
type Decision = { action: string; message?: string; payload?: { text?: string }; intervention_id?: string };

/** Resolve the hook service from the private discovery file written during Agent configure. */
function discover(): Service {
  try {
    const found = JSON.parse(readFileSync(DISCOVERY, "utf8"));
    return { endpoint: found.endpoint, token: found.token, logs: found.logs ?? DEFAULT_LOGS };
  } catch (error) {
    return { logs: DEFAULT_LOGS, reason: `discovery unreadable: ${(error as Error).message}` };
  }
}

/** Record an unusable hook service beside (never inside) hooks.jsonl. */
function recordFailure(logs: string, hook: string, call: Call, reason: unknown) {
  const line = JSON.stringify({ contract: "agent-hook/v1", hook, tool: call.tool ?? null, call_id: call.callID ?? null,
    reason: String(reason), at: new Date().toISOString() });
  console.warn(`[reliability hook] service unavailable for ${hook}; continuing without intervention: ${reason}`);
  try {
    mkdirSync(logs, { recursive: true });
    appendFileSync(`${logs}/reliability-bridge-errors.jsonl`, line + "\n");
  } catch (error) {
    console.warn(`[reliability hook] could not record bridge failure: ${(error as Error).message}`);
  }
}

/** POST one event with bounded retries; the request id makes the service replay its first decision. */
async function send(service: Service, hook: string, call: Call, payload: object): Promise<Decision> {
  const body = JSON.stringify({ request_id: randomUUID(), hook, tool: call.tool ?? null, call_id: call.callID ?? null, payload });
  const deadline = Date.now() + 10000;
  let failure: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response | undefined;
    try {
      response = await fetch(service.endpoint!, {
        method: "POST", body, signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${service.token}`, Connection: "close" },
      });
    } catch (error) {
      failure = error;
    }
    if (response) {
      if (!response.ok) throw new Error(`Hook core rejected event: ${response.status}`);
      return await response.json();
    }
    if (attempt === 2 || Date.now() >= deadline) break;
    await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
  }
  throw new Error(`Hook transport failed for ${hook} after bounded retries: ${failure}`);
}

/** The text of a tool result when every content part is text, else null (images and resources stay intact). */
function resultText(result: any): string | null {
  const content = result?.content;
  if (!Array.isArray(content) || content.length === 0) return null;
  if (!content.every(part => part?.type === "text" && typeof part.text === "string")) return null;
  return content.map(part => part.text).join("\n\n");
}

/** The text the model reads for one tool-result part of an outgoing request, or null. */
function feedbackText(part: any): string | null {
  const result = part?.result;
  if (result?.type === "text" && typeof result.value === "string") return result.value;
  if (result?.type === "error" && typeof result.value?.error?.message === "string") return result.value.error.message;
  return null;
}

export default {
  id: "insight.reliability-hook",
  async setup(ctx: any) {
    const service = discover();
    if (!service.endpoint || !service.token) {
      recordFailure(service.logs, "bridge.ready", {}, service.reason ?? "missing per-run hook endpoint");
      return;
    }
    const emit = async (hook: string, call: Call = {}, payload: object = {}): Promise<Decision> => {
      try {
        return await send(service, hook, call, payload);
      } catch (error) {
        recordFailure(service.logs, hook, call, (error as Error).message);
        return { action: "continue" };
      }
    };
    const applied = (decision: Decision, call: Call, text: string) =>
      emit("host.applied", call, { intervention_id: decision.intervention_id, feedback_sha256: hash(text) });

    let session: string | undefined;
    const primary = (event: any) => session !== undefined && event?.sessionID === session;
    const feedback = new Set<string>();
    const retries = new Set<string>();
    const codeModeCalls = new Set<string>();

    await emit("bridge.ready", {}, { host: "opencode-v2", contract: "agent-hook/v1", pid: process.pid,
      scope: "main_session_plugin_hooks; not_wire_transport" });

    await ctx.session.hook("prompt", async (event: any) => {
      session ??= event.sessionID;
    });

    await ctx.tool.hook("execute.before", async (event: any) => {
      if (!primary(event)) return;
      const call = { tool: event.tool, callID: event.id };
      const decision = await emit("tool.before", call, { arguments: event.input ?? {} });
      if (decision.action !== "error") {
        if (call.tool === "execute" && call.callID) codeModeCalls.add(call.callID);
        return;
      }
      const message = decision.message ?? "";
      await applied(decision, call, message);
      throw new Error(message);
    });

    await ctx.tool.hook("execute.after", async (event: any) => {
      if (!primary(event)) return;
      const call = { tool: event.tool, callID: event.id };
      // Code Mode children reuse the enclosing execute call ID. Only its outer result reaches the model.
      const nested = call.tool !== "execute" && codeModeCalls.has(call.callID);
      const text = event.status === "completed" && !nested ? resultText(event.result) : null;
      const decision = await emit("tool.after", call, { text });
      if (decision.action === "replace" && text !== null && typeof decision.payload?.text === "string") {
        event.result.content = [{ type: "text", text: decision.payload.text }];
        await applied(decision, call, decision.payload.text);
      }
    });

    await ctx.session.hook("context", async (event: any) => {
      if (!primary(event)) return;
      for (const message of event.messages ?? []) {
        if (message?.role !== "tool" || !Array.isArray(message.content)) continue;
        for (const part of message.content) {
          if (part?.type !== "tool-result") continue;
          const text = feedbackText(part);
          if (text === null) continue;
          const fingerprint = hash(text);
          const identity = JSON.stringify([part.name, part.id, fingerprint]);
          if (feedback.has(identity)) continue;
          feedback.add(identity);
          await emit("model.feedback", { tool: part.name, callID: part.id },
            { feedback_sha256: fingerprint, scope: "pre_provider_message_hook" });
        }
      }
    });

    await ctx.session.hook("http.response", async (event: any) => {
      if (!primary(event) || event.kind !== "primary") return;
      const status = event.response?.status;
      if (typeof status === "number" && status >= 400) {
        await emit("provider.error", {}, { name: "HTTPError", message: String(event.response?.statusText ?? ""),
          status_code: status });
      }
    });

    await ctx.session.hook("retry", async (event: any) => {
      if (!primary(event)) return;
      const attempt = event.attempt ?? null;
      const key = String(attempt);
      if (retries.has(key)) return;
      retries.add(key);
      await emit("provider.retry", {}, { attempt, message: String(event.error?.message ?? event.message ?? "") });
    });
  },
};

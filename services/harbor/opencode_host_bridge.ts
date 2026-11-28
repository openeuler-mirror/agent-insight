import { writeFileSync } from "node:fs";
import { createConnection } from "node:net";

const actions = { read: "read", write: "edit", edit: "edit", grep: "grep", glob: "glob", shell: "shell", patch: "edit" };
type ToolName = keyof typeof actions;
type Args = Record<string, unknown>;
type Result = { content?: string | Array<{ type: string; uri?: string; mime?: string; name?: string }>; output?: unknown };
type Invocation = { sessionID: string; agent: string; messageID: string; id: string; signal: AbortSignal };
type Executor = (input: Args, context: Invocation) => Promise<Result>;
type ReadVariant = { fields: { type: { ast: { literal: string } } }; make(input: object): unknown };
type Tool = { id: string; execute: Executor; input: unknown; output?: unknown; options?: { codemode?: boolean; pinned?: boolean } };
type Permission = { action: string; resource: string; effect: "allow" };
type PluginContext = {
  session: {
    hook(name: "prompt", callback: (event: { sessionID: string }) => Promise<void>): Promise<unknown>;
    update(input: { sessionID: string; permissions: Permission[] }): Promise<unknown>;
  };
  tool: {
    list(): Promise<readonly Tool[]>;
    transform(callback: (editor: {
      list(): readonly Tool[];
      get(id: string): Tool | undefined;
      remove(id: string): void;
      update(id: string, change: (tool: Tool) => void): void;
    }) => void): Promise<unknown>;
    hook(name: "execute.before", callback: (event: { tool: string }) => void): Promise<unknown>;
  };
  permission: {
    assert(input: { sessionID: string; agent: string; action: string; resources: string[];
      source: { type: "tool"; messageID: string; id: string } }): Promise<void>;
  };
};

function connect(tool: string, args: Args = {}, session = "", signal?: AbortSignal) {
  return new Promise<Result>((resolve, reject) => {
    const socket = createConnection(process.env.INSIGHT_TRIAL_SOCKET!);
    let data = "";
    let replied = false;
    const lease = tool === "ready";
    const lost = () => {
      if (replied && !lease) return;
      try {
        writeFileSync(process.env.INSIGHT_TRIAL_FAILURE!, "bridge-disconnected");
      } finally {
        process.exit(1);
      }
    };
    const abort = () => {
      replied = true;
      socket.destroy();
      reject(signal?.reason ?? new Error("Harbor tool cancelled"));
    };
    signal?.addEventListener("abort", abort, { once: true });
    socket.on("close", () => signal?.removeEventListener("abort", abort));
    if (signal?.aborted) { abort(); return; }
    socket.setEncoding("utf8");
    socket.on("error", lost);
    if (lease) socket.setTimeout(5000, lost);
    socket.on("connect", () => socket.write(JSON.stringify({
      token: process.env.INSIGHT_TRIAL_TOKEN,
      trial: process.env.INSIGHT_TRIAL_ID,
      tool, args, session,
    }) + "\n"));
    socket.on("data", chunk => {
      data += chunk;
      if (!data.endsWith("\n")) return;
      let response;
      try { response = JSON.parse(data); } catch { return lost(); }
      replied = true;
      if (lease) {
        if (!response.ok) return lost();
        socket.setTimeout(0);
        socket.unref();
      } else {
        socket.destroy();
      }
      if (response.ok) resolve(response.result);
      else reject(new Error(response.text));
    });
    socket.on("end", lost);
  });
}

export default {
  id: "insight.harbor-trial-tools",
  async setup(ctx: PluginContext) {
    let ready = false;
    const executors = new Map<string, Executor>();
    for (const [id, action] of Object.entries(actions)) {
      executors.set(id, async (args, invocation) => {
        if (!ready) throw new Error("Harbor Trial tools are not ready");
        const { sessionID, agent, messageID, signal } = invocation;
        const resources = id === "patch"
          ? [...String(args.patchText).matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map(match => match[1])
          : [String(id === "shell" ? args.command : id === "grep" || id === "glob" ? args.pattern : args.path)];
        await ctx.permission.assert({ sessionID, agent, action, resources,
          source: { type: "tool", messageID, id: invocation.id } });
        return connect(id, args, sessionID, signal);
      });
    }

    await ctx.tool.hook("execute.before", event => {
      if (!ready || !executors.has(event.tool)) throw new Error("Tool is not bound to this Harbor Trial");
    });
    const replaced = new Set<string>();
    await ctx.tool.transform(editor => {
      replaced.clear();
      for (const tool of editor.list()) {
        const bridgeExecute = executors.get(tool.id as ToolName);
        if (!bridgeExecute) {
          editor.remove(tool.id);
          continue;
        }
        const variants = tool.id === "read" ? (tool.output as { members?: ReadVariant[] })?.members : undefined;
        if (tool.id === "read" && (!variants || !["text-page", "list-page", "file"].every(
          type => variants.some(variant => variant.fields?.type?.ast?.literal === type && typeof variant.make === "function")
        ))) {
          editor.remove(tool.id);
          continue;
        }
        editor.update(tool.id, draft => {
          draft.execute = variants ? async (input, invocation) => {
            const result = await bridgeExecute(input, invocation);
            const output = result.output as { type: string };
            const variant = variants.find(item => item.fields.type.ast.literal === output.type);
            if (!variant) throw new Error("Unsupported OpenCode read result");
            return { ...result, output: variant.make(output) };
          } : bridgeExecute;
          draft.options = { ...draft.options, codemode: false };
          delete draft.options.pinned;
        });
        const updated = editor.get(tool.id);
        if (updated && updated.execute !== tool.execute && updated.input === tool.input && updated.output === tool.output) {
          replaced.add(tool.id);
        } else {
          editor.remove(tool.id);
        }
      }
    });
    const catalog = await ctx.tool.list();
    if (replaced.size !== executors.size || catalog.length !== executors.size
      || catalog.some(tool => !replaced.has(tool.id))) {
      throw new Error("OpenCode native tool catalog could not be bound to Harbor");
    }
    // Session rules are applied after the deny rules from startup.
    const permissions: Permission[] = [
      ...[...executors.keys()].map(resource => ({ action: "tool.use", resource, effect: "allow" as const })),
      ...[...new Set(Object.values(actions))].map(action => ({ action, resource: "*", effect: "allow" as const })),
    ];
    await ctx.session.hook("prompt", async ({ sessionID }) => {
      if (!ready) throw new Error("Harbor Trial tools are not ready");
      await connect("bind", {}, sessionID);
      await ctx.session.update({ sessionID, permissions });
    });
    await connect("ready", { tools: [...replaced] });
    ready = true;
  },
};

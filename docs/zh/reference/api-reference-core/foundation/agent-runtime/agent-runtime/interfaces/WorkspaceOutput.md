# Interface: WorkspaceOutput

描述 `AgentRuntime.runWorkspace` 返回后工作区中的文件。

## Remarks

只返回运行后仍然存在的已声明路径。每个文件按 UTF-8 读取，总大小不能超过 512 KiB；否则调用被拒绝并抛出 `AGENT_RUNTIME_FAILED`。

## Properties

### files

```ts
readonly files: Record<string, string>;
```

运行后已声明路径的内容，以声明的相对路径为键。

### text

```ts
readonly text: string;
```

Agent 的最终回复。

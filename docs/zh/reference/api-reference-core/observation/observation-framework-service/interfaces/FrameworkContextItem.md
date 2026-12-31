# Interface: FrameworkContextItem

`Claude Code` 会话的一个上下文条目。

## Properties

### kind

```ts
readonly kind: 
  | "system_prompt"
  | "hook_context"
  | "tool_output"
  | "subagent_map"
  | "turn_end";
```

上下文条目的类型；`value` 为条目本身。

### value

```ts
readonly value: Readonly<Record<string, ObservationValue>>;
```

上下文条目本身。

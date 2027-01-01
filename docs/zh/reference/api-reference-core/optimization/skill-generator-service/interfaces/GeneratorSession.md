# Interface: GeneratorSession

一个生成会话及其消息和文件草稿。

## Extends

- [`GeneratorSummary`](GeneratorSummary.md)

## Properties

### files

```ts
files: object[];
```

草稿的文件。

#### content

```ts
content: string;
```

文件的文本。

#### path

```ts
path: string;
```

`/workspace` 下的绝对路径。

### id

```ts
id: string;
```

会话 id。

#### Inherited from

[`GeneratorSummary`](GeneratorSummary.md).[`id`](GeneratorSummary.md#id)

### messages

```ts
messages: object[];
```

会话的请求和结果，最早的在前；最多 128 条消息。

#### content

```ts
content: string;
```

请求的文本；结果消息则为 `SKILL.md` 的内容。

#### id

```ts
id: string;
```

消息 id。

#### role

```ts
role: "user" | "agent";
```

`user` 表示请求，`agent` 表示生成的结果。

### settings

```ts
settings: GeneratorSettings;
```

最近一次生成的设置；新会话为默认值。

### title

```ts
title: string;
```

会话标题。

#### Inherited from

[`GeneratorSummary`](GeneratorSummary.md).[`title`](GeneratorSummary.md#title)

### updatedAt

```ts
updatedAt: string;
```

最后修改时间，ISO 8601 字符串。

#### Inherited from

[`GeneratorSummary`](GeneratorSummary.md).[`updatedAt`](GeneratorSummary.md#updatedat)

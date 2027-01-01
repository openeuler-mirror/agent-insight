# 诊断 API 通用对象

下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。

错误码见[错误码总表](error-codes.md)。

## Asset（制品引用对象）

```json
{
  "id": "artifact-9f2c",
  "revision": "r3",
  "digest": "sha256:5f2c8a1d0b7e4c3a9d6f1e2b8c7d0a5f4e3b2c1d0f9e8a7b6c5d4e3f2a1b0c9d",
  "sizeBytes": 2048
}
```

### 属性

- `id` (string)，必填，最小 1 个字符 — 产物编号。
- `revision` (string)，必填，最小 1 个字符 — 产物版本。
- `digest` (string)，必填，最小 1 个字符 — 内容摘要。
- `sizeBytes` (integer)，范围 1 到 67108864 — 字节长度，范围 1 到 67108864。读取有大小上限的证据时必填，引用 Trace 时可省略。

## Evidence（证据对象）

```json
{
  "artifact": {
    "id": "artifact-9f2c",
    "revision": "r3",
    "digest": "sha256:5f2c8a1d0b7e4c3a9d6f1e2b8c7d0a5f4e3b2c1d0f9e8a7b6c5d4e3f2a1b0c9d"
  },
  "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
  "kind": "trace",
  "role": "primary"
}
```

### 属性

- `artifact` ([Asset](#asset制品引用对象))，必填 — 证据所在的产物，见 [`Asset`](#asset制品引用对象) 对象。
- `traceId` (string)，最小 1 个字符 — 证据所属的 Trace。省略时按 `kind` 解析，未指定 `kind` 的 Trace 引用默认为 `trace`。
- `kind` (string) — 证据类型。
- `schema` (`DiagnosisSchemaRef`) — 证据的数据结构标识，包含 `type` 和 `version` 两个字符串字段。
  - `type` (string)，必填 — 数据结构类型。
  - `version` (string)，必填 — 数据结构版本。
- `role` (enum)，取值 `"primary"`、`"context"` — 证据在诊断中的角色。

## AnalyzerRef（分析器引用对象）

```json
{
  "key": "trace-anomaly",
  "version": "1.0.0"
}
```

### 属性

- `key` (string)，必填，最小 1 个字符 — 分析器的登记键。
- `version` (string)，必填，最小 1 个字符 — 分析器版本。创建任务时可省略整个 `analyzer`，由平台按默认配置解析；任务记录实际使用的版本。

## SkillBaseline（Skill 基线对象）

```json
{
  "name": "order-lookup",
  "version": 3,
  "digest": "sha256:1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809"
}
```

### 属性

- `name` (string)，必填 — Skill 名称。
- `version` (integer)，必填，最小 1 — Skill 版本，最小为 1。
- `digest` (string)，匹配 `^sha256:[a-f0-9]{64}$` — Skill 文件摘要，格式为 `sha256:` 加 64 位十六进制。

## DiagnosisSourceRef（来源引用对象）

可信来源适配层生成的关联标识，不授予证据访问权限。

```json
{
  "type": "execution",
  "id": "execution-1"
}
```

### 属性

- `type` (string)，必填 — 来源类型，例如 `execution`。
- `id` (string)，必填 — 来源记录的编号。

## DiagnosisContextSnapshot（上下文快照对象）

受理时冻结、持久化的版本化来源上下文；按 schema 显式消费，不替代主要证据。

```json
{
  "schema": {
    "type": "experiment-case",
    "version": "1"
  },
  "value": {
    "experimentId": "exp-7",
    "caseId": "case-42",
    "resultIds": [
      "result-1"
    ]
  }
}
```

### 属性

- `schema` (`DiagnosisSchemaRef`)，必填 — 快照的数据结构标识，包含 `type` 和 `version` 两个字符串字段。
  - `type` (string)，必填 — 数据结构类型。
  - `version` (string)，必填 — 数据结构版本。
- `value` (`DiagnosisOptions`)，必填 — 快照内容，结构由 `schema` 决定。

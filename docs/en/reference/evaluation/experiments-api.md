---
title: "Experiment HTTP API"
description: "Create, start, query, rename, cancel, and delete ordinary experiments."
keywords: ["Agent Insight", "experiment API", "evaluation tasks", "asynchronous execution"]
changefreq: "monthly"
---

This reference covers common ordinary-experiment calls and asynchronous behavior. Benchmark, Skill, and LLM comparison experiments use different branches, so requests and responses are not interchangeable. See the [experiment guide, Chinese](../../../zh/how-to/evaluation/experiments.md) and [HTTP identity conventions](../platform/http-api.md).

## Queries

| Endpoint | Parameters and response |
| --- | --- |
| `GET /api/experiments` | `limit` defaults to `20`, bounded to `1`–`100`; `offset` defaults to `0`; optional `skillName`. Returns `{ items, total, limit, offset }`. The ordinary list excludes deleted records, drafts, and several Skill-specific scopes |
| `GET /api/experiments/agents` | Returns `{ agents, traceGenerationDiagnostics }`. Storage Core groups the main Traces visible to the current account by Agent and framework. If the historical lookup fails, the response still includes candidates from online clients and a `HISTORICAL_TRACE_UNAVAILABLE` diagnostic. |
| `GET /api/experiments/:id` | Experiment details, Cases, results, and phase information; fields vary by experiment type, so a list-item type cannot describe every detail response |
| `GET /api/experiments/cancellations` | Up to 100 current-user `pending` cancellation records as `{ cancellations }`, not the complete cancellation history |

List items retain the existing Agent identity in `agentName` and may include an optional display field, `agentLabel`, read from `configSnapshotJson.agentLabel`. The ordinary experiment wizard stores the full JiuwenSwarm display name and platform in `configSnapshot.agentLabel` for list and detail presentation. The detail page reads the existing `configSnapshot.agentLabel` field from the detail response; `agentName` in detail responses and reusable configurations remains the Agent identity. This label is not used for dispatch or Trace matching. Same-configuration experiments retain the snapshot. Missing, blank, or invalid label snapshots omit the list field `agentLabel`; both views fall back to `agentName`. Experiment lists and ordinary single-group details do not require the current client Agent catalog.

Send the current account Key; the server resolves identity from that Key. The `user` parameter only checks the requested account and cannot override the authenticated account. Ordinary lists and details return `401` for missing or mismatched identity. Creation, execution, Case append and retry branches retain their own identity error responses. Legacy requests without asset versions also require authentication.

Execution progress in experiment details is read through a consistent transaction snapshot using only required fields. A transaction is limited to 30 seconds, with a shared 35-second wait budget across at most two attempts. Only `P1008/P2028/P2034` trigger one retry, logged with its code and elapsed time. Persistent failures still return errors; retries do not rerun Agents or evaluators or rewrite experiment records. When a background refresh succeeds, the UI exits the full-page loading state and displays the result.

### Candidate Traces for JiuwenSwarm enterprise Agents

`GET /api/experiments/agents` retains each enterprise candidate's `jiuwen-ee-<hash>` identity and separate execution targets. Historical root Trace counts use the mapped name and are not multiplied by the number of clients.

`GET /api/experiments/traces?agent=jiuwen-ee-<hash>` resolves `agentCatalog[].traceAgentName` from the current user's stored capabilities of clients that have not been unbound. Storage Core retrieves root Traces for the authenticated account, the resolved name and `framework=jiuwenswarm`, with the existing time, search, model, tag and pagination filters. Ordinary Agent identifiers keep their existing matching behavior. Case append, watch mode and LLM comparison pairing use the same resolver. Creating, cloning, viewing or rescanning a comparison pairs root Traces from the current user by mapped name, JiuwenSwarm framework and group model. Offline clients and unavailable models do not invalidate stored mappings. If the mapping is missing, comparison details still return `200` with saved pairs, outputs and scores. The reason appears in `pairing.mappingWarning`. Creating, cloning and rescanning still require a valid mapping.

The optional capability field `traceAgentName` comes from the Manager authorized directory's `agent_name`, never from splitting a display label. A trimmed name must contain 1–128 Unicode code points and no control characters; invalid values count as missing. The existing ingestion convention maps the `default` sentinel to `jiuwenswarm`. Existing Trace records retain their `agentName` and experiments retain their execution identifiers.

Missing mappings return `409` with `{ error, code: "JIUWEN_TRACE_AGENT_NAME_MISSING" }`. Watch mode retries a missing mapping after capability updates. When clients report different valid names for one ID, Insight uses an online client. If several are online, the lowest client record ID wins so heartbeats do not switch the name. If none are online, Insight uses the most recently seen client with a mapping. Trace listing, Case append, pairing and watch mode use the selected name automatically. Traces with the same user, framework and name share the candidate pool. Current metadata does not isolate instances/groups or freeze mappings after renames, directory removal or client unbinding.

## Create an ordinary single-group experiment

`POST /api/experiments` accepts JSON. This example supplies existing input/output; it does not ask an Agent to generate a Trace:

```json
{
  "name": "Example experiment",
  "type": "single",
  "evaluatorIds": ["preset-agent-task-completion"],
  "cases": [{
    "input": "Return the sum of 1 and 1",
    "actualOutput": "2",
    "referenceOutput": "2"
  }]
}
```

`name` must be nonempty after trimming, and `evaluatorIds` must contain at least one item. Non-watch mode needs at least one Case. Watch mode uses `watchMode: true` and a nonempty `agentName`. Cases can reference `executionId` / `taskId`, and support `datasetInput`, reference output, and evaluator context. Reference-answer requirements depend on evaluator metadata. The ordinary branch returns `200` with `{ id }`; the new record is a draft, not a completed evaluation.

The Benchmark dataset branch has its own binding, Case selection, and execution settings and can return `201`. Ordinary experiments cannot select `benchmark:` evaluators. Do not apply the ordinary payload to a Benchmark or frozen Skill-snapshot experiment. See [evaluator output and runtime settings](./evaluator-output.md) and [environment preparation](./execution-environment.md).

## SQLite asset versions and per-turn Cases

Ordinary experiments can send `assetVersions:{agent?:versionId,dataset?:versionId,evaluators?:{[evaluatorId]:versionId}}`. The server checks version ownership using the real account Key and freezes definitions rather than trusting caller-supplied snapshots. Dataset Cases use `datasetId/datasetCaseId`; turn definitions are preserved in `caseValues.turns`. Execution receives only `{version:1,turns:[{id,input}]}`, without expected answers or scoring rules.

Native multi-turn generation requires explicit OpenCode v2 session-continuation capability. Evaluation starts after every configured turn and the final Trace are complete. Unsupported targets fail explicitly instead of executing only the first input. Requests without turn definitions retain the single-turn workflow.

An experiment with a frozen dataset version can append only Cases from that version. Duplicate inputs require explicit Case selection, and a repeated Trace does not overwrite existing references, rules or results. An explicit `referenceOverride` records the experiment-only final reference change and its original version provenance; frozen turn rules stay unchanged. See the [asset version contract, Chinese](../../../zh/reference/platform/api-and-contracts.md#sqlite-评测资产版本与逐轮-case) for version endpoints and draft revision checks.

For Jiuwen enterprise Agents, manual append and watch mode check the current directory mapping again before adding a Case. If the mapping is missing, manual append returns `409` with `JIUWEN_TRACE_AGENT_NAME_MISSING` and watch mode retries the Trace on a later scan. With a valid mapping, the Trace must still belong to JiuwenSwarm and match the frozen platform and dataset Case.

## Start and completion

`POST /api/experiments/:id/run` starts an existing experiment. An ordinary response normally contains `{ status: "running" }`; an already-running task includes `alreadyRunning: true`. Benchmark returns `202` and can include `runId`. Other branches can include Trace-generation or fault-injection information. The response acknowledges start or acceptance; query details for progress.

| State layer | Interpretation |
| --- | --- |
| Experiment | Detail `status`, commonly `draft/running/done/failed`; inspect additional fields for watch and cancellation flows |
| Result row | Case × evaluator `status`, such as `pending/running/done/failed/cancelled`. A failed evaluation execution differs from a valid `verdict: fail` result |
| Trace generation | Agent exit can be followed by waiting for collection and ingestion. Retain the Trace ID and inspect the failure stage |
| Cancellation | Inspect the cancellation record and actual exit confirmations. A delete marker or successful command receipt does not prove process exit |

After an interrupted request, query state before retrying. Creation does not promise a general client idempotency key; repeated creates can produce multiple experiments. Evaluation timeouts and retries are distinct from model-connection test timeouts.

## Rename and stop watching

`PATCH /api/experiments/:id` changes one field per request:

- `{ "name": "New name" }`: trimmed length `1`–`120`; returns `{ success: true, name }`. Status, frozen configuration, and historical results are unchanged.
- `{ "watchMode": false }`: stops watching for new Traces; returns `{ success: true, watchMode: false }`. It does not terminate already running work.

Do not combine both fields. `watchMode: true` is not supported by this PATCH.

## Stop and logically delete

| Endpoint | Semantics |
| --- | --- |
| `DELETE /api/experiments/:id?stop=true` | Request cancellation and logically delete the experiment. Returns `{ deleted: true, cancellation }`, with `200` if confirmed or `202` if pending |
| `DELETE /api/experiments/:id` | Retains draft rollback deletion. An experiment that has started can return `409`; this is not a substitute for stopping it |
| `DELETE /api/experiments/:id/cases/:caseId` | Deletes an owned Case and returns `experimentDeleted`; deleting the final active Case also logically deletes its experiment. Skill use-case/A/B flows additionally accept `dataset:<sourceCaseId>` |

Pending cancellations persist and retry; late results cannot revive deleted records. Cancelling an HTTP request only stops local waiting. Use server-side cancellation state to confirm termination.

## Errors and implementation

Common statuses include `400` for invalid parameters or missing identity, `404` for a missing or differently owned target, `409` for state conflicts, `503` when a Trace-generation task cannot be created, and `500` for service failure. Environment, Benchmark, and Trace-generation errors may add `code`; read the [relevant protocol](./benchmark-protocol.md). Preserve the response rather than decoding every branch as `{ id }`.

Sources: [experiment routes](https://gitcode.com/openeuler/agent-insight/blob/master/src/app/api/experiments/route.ts), [start](https://gitcode.com/openeuler/agent-insight/blob/master/src/app/api/experiments/%5Bid%5D/run/route.ts), and [details/control](https://gitcode.com/openeuler/agent-insight/blob/master/src/app/api/experiments/%5Bid%5D/route.ts).

[中文权威版本](../../../zh/reference/evaluation/experiments-api.md)


## Viewing Benchmark evidence

Benchmark Case details expose the original evaluation files for preview and download. Relative folders and Unicode filenames are retained in the platform; individual downloads use the original basename and do not preserve a directory tree. Source labels distinguish integration-declared official files/API returns, runtime output, platform diagnostics and undeclared historical sources. Labels alone do not prove scoring correctness. Text previews show the stored original content; Markdown files (identified by `text/markdown`, `.md` or `.markdown`) default to a formatted preview with a source toggle, without enabling raw HTML. Downloads always return the original bytes; summaries and scores do not replace attachments. Collection failures must remain explicit rather than being hidden behind a successful score.

### Diagnosis runs and optimization inputs

Single-group experiment creation computes a dataset Case contentHash on the server from the original input, expected output, values (including evaluator catalogs), and evaluationFocus. Matching may normalize whitespace, but stored inputs and reference answers retain their original text. Diagnosis retests check exact text and fingerprints for new records. Legacy records accept only the original text or its historical trim-and-collapse-whitespace transformation, without rewriting baseline answers. Changes to frozen diagnosis inputs, answers, executions, or scores remain blocking and produce specific errors.

Use an authenticated API key. POST selected resultIds to `/api/experiments/:id/cases/:caseId/diagnoses` with preview=true. Confirm with requestKey and expectedInputHash to receive a runId. A new requestKey creates a new run even for identical evidence; retries with the same requestKey and input return the same run. The force field remains accepted for compatibility but is no longer required to start a new run. Changed evidence returns 409 and insufficient execution evidence returns 422. GET the same collection for current-format diagnosis runs, including their IDs, statuses and detail links. The snapshot limit is 16 MiB.

GET `/api/agent-debug/runs?runId=…` for status, error, ready artifacts and candidate review progress. Add `input=1` for the frozen evaluation input and Skill baseline metadata, or `artifact=output` for the validated root-cause report. To start a Trace diagnosis, POST executionId, optional anchors and an optional UUID v4 runId to `/api/agent-debug/runs`; the response is 202 with the run record.

GET `/api/skills/by-name/:name/diagnosis-inputs?version=N` for the baseline. POST to the same path with runId, findingIds, baseVersion, expectedContentHash, constraints and skillRelevanceConfirmed. baseVersion must equal the recorded execution version, and expectedContentHash must match both the execution snapshot and historical version. Missing execution versions or hashes return 409; baselineVerified cannot bypass validation. The returned sessionId opens the draft plan in the workbench. Identical selections and constraints for the same user can reuse the draft; its evidence snapshots are independent of the original diagnosis cache.

The UI opens a returned runId at `/agent-debug?runId=…`. Case and Trace diagnoses read their respective inputs, progress and reports through `/api/agent-debug/runs`. See the [fault diagnosis guide, Chinese](../../../zh/how-to/diagnosis/agent-debug/diagnosis.md) for the user workflow.

Diagnosis uses the built-in `agent-debug-diagnosis` Skill and publishes output.json only after validation. Each step's fm_list records fault modes, development, evidence and repair suggestions. Failed runs return status=failed and error rather than a successful empty report. A valid empty report `[]` does not establish that the execution is problem-free. Optimization imports require traceable root-cause evidence and Skill repair actions; external tool faults cannot directly initiate Skill edits.

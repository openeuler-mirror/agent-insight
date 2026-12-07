# Viewing and Importing Traces

> The Chinese documentation (`docs/zh/how-to/observability/view-traces.md`) is the authoritative source. This page is a condensed English mirror of the trace viewing and import workflows.

Collector records retain their source namespace. Timestamp lists, statistics and common facets use batch reads with access, receipt and revision checks. Reservations without a published summary do not contribute to totals. Complex filters retain compatibility reads. To roll back, set `trace_list_optimization.enabled` to `false` in the Storage Core configuration and restart the application.

## Viewing traces

In the detail view, open **Token Top 5** and select an entry to jump to that call. Calls with only component counts, such as input and output tokens, also qualify, including a reported zero. If the trace has LLM calls but no usable token counts, the tab shows **N/A**. All-zero placeholders from older collectors are treated as missing when the original measurement cannot be confirmed.

For accounts with access to multiple users, the user filter counts published traces visible to the current account.

The trace list supports filtering by agent, framework, user tags, and keywords. Click a row to open the trace detail; browser back returns to the list with the previous filters and page preserved. After a successful import, the same back/forward behavior applies to the imported trace's detail page.

The **Agent** column shows `jiuwenswarm` for JiuwenSwarm root traces that report the default name `main_agent`. Custom Agent names appear as reported.

The list automatically retries brief network and service failures. If the initial load still fails, select **Retry**. A background refresh keeps the last successful page and shows its update time if the delay persists. Expired sessions and permission errors clear the records. Visible lists refresh about every 5 seconds for running traces, every 15 seconds otherwise, and every 30 seconds once stable. Repeated failures extend the interval up to 60 seconds.

Trace detail loads up to 50 Span structures on opening and up to 50 more per batch as you scroll near the end of the call tree. If the tree is too short to scroll, select **Show more calls**.

Opening traces from an Agent overview card selects that Agent and its matching scope: main Agents use root-only scope, while subagents use subagent-only scope.

For xiaoO Benchmark runs, open the trace from the Case and select the first LLM node to read the recorded task instruction under **Input → Current input**.

In a JiuwenSwarm team trace, expand an identified member to see its model calls, tools and skills, even when the team shares one session. A member whose parent is a common team container appears under the leader. When a member names another member as its parent and a matching task dispatch is present, it appears under that caller. Membership alone does not count as a task spawn. Replaying the same trace through the collector preserves the member's session ID across username changes within the same workspace and authenticated principal. Paged trace views preserve the same member names and call ownership.

New accounts no longer receive built-in example traces, and startup removes examples injected by older versions. If any remain, an administrator's all-user list shows at most three, preferring the administrator's own records. Other users' real traces remain visible. Selecting a specific user or opening a trace directly still shows that user's complete records.

## Batch importing traces

Use **Import Trace** in the top-right corner of the trace list. You can select multiple JSON files exported from Agent Insight, or drag and drop them onto the import window. Limits: 50 MB and 500 execution nodes per file.

Each file is imported independently — one file failing never interrupts the others. The window shows overall progress plus a per-file status: **Waiting / Importing / Imported / Failed / Stopped**, with filters for all, succeeded, failed, and not-imported.

- Imports belong to the current user. Non-conflicting original IDs are kept; only IDs already present in the target database are remapped, and parent-child relations plus session references are rewritten together. OTel trace/span IDs are preserved.
- Failed rows show a short reason; **View reason** expands the details. Recoverable failures (network or service temporarily unavailable) support per-item retry and batch retry of recoverable failures; permanent failures (validation errors, oversized files) offer no retry. Retrying never re-imports files that already succeeded.
- **Stop remaining imports** immediately stops files that have not started; the file currently importing finishes normally. **Cancel** asks for confirmation; confirming closes the window immediately while started imports finish in the background and pending files never start. Already-imported data is kept and never rolled back by stop or cancel.
- **View trace** on a succeeded row opens the trace detail in a new browser tab, using the real imported trace identifier (after ID remapping).

## Trace timing and standalone tools

Detail reads and history repair use the same active duration, excluding idle gaps between user turns. Structure, single-interaction and full-session reads retain that derived value rather than overwriting it with a historical wall-clock value. Standalone tools without explicit call-ID/parent evidence remain fully preserved and do not add an LLM call or acquire a guessed parent by timing.
## DeepSeek Harness existing-data first version

The right pane has Overview, Context, Adjacent diff and Events tabs. The original SPAN tree, 900px split-pane breakpoint and node detail layout are preserved. Overview retains the original header and body scrolling. Overview shows the original node details only; context-event counts and cards are available in Events without duplication in Overview. Previous/Next preserves the tab.

Category trends use only validated dsh-context 0.85.1 facts projections. Category tokens are approximate estimates, separate from provider usage. Missing projections stay unknown; additional request-member byte/token capture is not a fallback.

Adjacent comparisons require a validated same-session delta with an adjacent base. They show projected node counts and estimated tokens, not full membership or body differences. Missing history, incompatible versions, identity mismatches and invalid bases remain explicit. Member-capture fallback is excluded.

Events retain projected seq/kind/tokens, count/grossTokens and available from/to model names. Their request interval does not establish causality. Summary bodies and complete pruned items are unavailable in the current adapter output. Model events without model identities are explicitly unverified switches.

The collector does not register additional request-membership capture hooks; it extracts existing native summary/checkpoint text from session events. Existing projection access requires the matching plugin and connection service, independent of member-capture settings. Restart Harness to load changes. Reading/transporting existing data is new integration work, not evidence that old OTLP already contained it. Historical enhanced-body APIs remain governed but are not exposed in this first-version dashboard.

Existing-source detail: delta.viewNodes and facts.nodes.archive provide node metadata and at most 80 characters of the first text block, not full requests or summaries. Archived gone markers identify replacement nodes; association with compaction/pruning is approximate. Tool bodies are usually absent. Preview copies require authenticated loading, redaction, existing quotas and a maximum seven-day TTL. No additional Agent request capture is registered.
### Issue 381 live verification update

On 2026-11-20, a new real Harness Headless session automatically exported requests #18 and #26 and linked them to two LLM steps. The second projection added one assistant node and one bash-result node. Overview shows the original node details; context changes are available in Events. The entire-session empty state explicitly refers to the available Trace window.

These are existing dsh-context projected nodes and estimated tokens, not complete model request bodies. Preview loading requires Trace authorization; absent tool-result bodies remain unavailable. Subsequent runs in the same session verified model changes #40/#86, native manual compaction #50, and prune #75 produced by a controlled invocation of the installed native pruning methods. The before/after intervals are #26→#44, #44→#62 and #70→#89. This is not acceptance of the default 0.8 automatic pressure path: the Web profile does not mount toolResultPruner.

Native summary/checkpoint text is now stored separately after redaction and loaded on disclosure under Trace authorization, quotas and a fixed seven-day maximum TTL. Projection previews remain limited to 80 characters and are labeled separately. Existing historical records require reprocessing through the new admission path to obtain body references. A pruning replacement also overwrites the original tool completion timestamp and inflates its duration; that issue remains unresolved.

Events defaults to the whole session, with an optional before-this-request interval filter. Context source details are collapsed; content loads when expanded. Timed-out reads are cancelled and their peers disposed. At most two uncooperative underlying reads are retained; the next session can recover after one hang, while two persistent hangs stop further admission until completion or plugin recovery.

Detail tabs stay at the top of the panel. Request identity belongs inside the content area, so switching tabs does not insert a header above the tab bar.

## Dashboard trends and refresh

The dashboard counts executions in the selected window and the preceding window of the same duration. Imported sessions without an execution remain in storage and do not contribute to these metrics. While summaries are being prepared, the dashboard shows available metrics and resumes comparisons once both windows are complete. A temporary refresh failure shows the time of the last successful read. The page retries automatically and reloads when you switch accounts or time windows.

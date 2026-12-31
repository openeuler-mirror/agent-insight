# Inspect a session and its calls

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/observability/view-traces.md)

[MCTS and cross-session collaboration](collaboration.md)

1. In **Agent Overview**, check time, ownership and platform. The openJiuwen filter includes `jiuwen`, `openjiuwen` and `jiuwenswarm`. Clear filters before searching by name.
2. Search **Trace Analysis** by ID or prompt. Check the time range, user, status and scope. The default scope lists main Agents. Change it to locate a subagent execution.
3. Open a row. Select a user message, then inspect related model, tool and Skill spans. The right panel shows inputs, outputs and errors. Scroll for more spans and clear span filters to recover hidden context.
4. Use inference analysis to check [gateway request IDs](inference-gateway.md). Add the trace to a dataset or [score it directly](../evaluation/experiments.md).

![Order traces](../../../images/trace.en.png)
![Execution tree and span details](../../../images/trace-detail.en.png)

## Interpret the timeline

- Collectors supporting session aggregation can report multiple prompts under one trace. Retries and delegations can produce multiple model calls per prompt.
- Parents cover children and siblings can overlap. Summing durations double counts work. Frameworks reporting active turns exclude the idle interval between user requests. A point event without a duration may display 0 ms.
- An iteration can belong to the same Agent. Check execution identity, parent span and delegation evidence. Avoid adding child totals to an already aggregated parent.
- Langfuse Agent, Generation and Tool observations appear as Agent, LLM and Tool nodes. Model details show reported messages, model parameters and token usage. Tool and Agent details show inputs and outputs. Previously ingested traces also support these fields, and ordinary Chain spans retain their call relationships.
- Langfuse traces prioritize the current question. A pending question at the end of the history can supply missing input. When the first call lacks a question, the trace checks later calls by the same Agent. Answered messages and plain-text model prompts do not override the current question in the metadata. Full and paginated details skip the generated User node only when the main Agent already has its own User node. The final answer comes from the explicit result, the current turn’s last nonempty assistant reply, or the Agent’s own model response. Child Agents do not inherit the trace-level question. LLM details separate history and current input using consecutive calls within the same Agent. The call tree collapses framework wrappers such as LangGraph by default, retaining ordinary chains, failed nodes, and call relationships. Select Show framework nodes to inspect the original hierarchy.
- For Langfuse, the main trace covers the whole execution. Each child Agent row and its detail statistics cover that Agent's own model and tool calls. Nested Agents remain visible in the call tree and can be opened individually.

## Compare versions

Select traces and apply a **version tag**. Confirm that the tag appears on each record. Open **Version Analysis** for the same interval. Business tags support filtering but do not define versions. When scores are missing, check trace count, success rate and scoring coverage. A missing score differs from a zero.

## Inspect runtime quality

Use one time range for the model, Agent and Skill tables in the dashboard. Page through details below each table. Open `/quality` on the same site to inspect process, cost and error signals. Select a populated trend interval to see the matching executions. Check coverage before comparing averages. Successful execution alone cannot establish answer accuracy.

## Follow collaboration

Use the call tree for delegation inside a trace. For cross-session collaboration, open the collaboration graph after the integration has sent relationship data. Shared names and timestamps alone cannot establish a relationship.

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

## Compare versions

Select traces and apply a **version tag**. Confirm that the tag appears on each record. Open **Version Analysis** for the same interval. Business tags support filtering but do not define versions. When scores are missing, check trace count, success rate and scoring coverage. A missing score differs from a zero.

## Inspect runtime quality

Use one time range for the model, Agent and Skill tables in the dashboard. Page through details below each table. Open `/quality` on the same site to inspect process, cost and error signals. Select a populated trend interval to see the matching executions. Check coverage before comparing averages. Successful execution alone cannot establish answer accuracy.

## Follow collaboration

Use the call tree for delegation inside a trace. For cross-session collaboration, open the collaboration graph after the integration has sent relationship data. Shared names and timestamps alone cannot establish a relationship.

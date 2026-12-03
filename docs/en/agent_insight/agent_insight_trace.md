# Trace

Trace records the execution process of an agent, helping you view model requests, tool calls, Skill calls, and sub-agent tasks and locate steps that take a long time or encounter errors.

- **Trace**: The trace record of one execution.
- **Span**: An execution node in a trace, such as a model request or a tool call.
- **Main Agent/Sub-agent**: The agent that executes the entry task and the sub-task agent spawned during execution, respectively.

## Searching for Execution Records

### Prerequisites

The agent connection is complete, and a task has actually been executed in the connected agent.

### Procedure

1. On the left, choose **Runtime Observability > Trace Analysis**.
2. Select the time, execution status, framework, and agent based on when the issue occurred. When the page first opens, it displays records attributed to **User** and only main agents by default.
3. To troubleshoot sub-tasks, change **Scope** to **Sub-agents only** or **Root + sub-agents**. Selecting only the sub-agent type does not automatically change the scope.
4. In the search box, enter keywords from the task content or output. You can also select a field, operator, and value from the field list to add precise conditions.
5. For more conditions, click **Filters** and filter by Skill, sub-agent type, model, duration, or Tokens. Duration conditions in the list are in seconds.
6. Click a record row or **Details** to open the execution details.

### Result

The list displays execution records that meet the conditions, and the top of the list displays the number of executions, the average duration, and the tool error rate. By default, records are sorted by execution time from newest to oldest. Click the Agent, Execution Status, Tokens, or Execution Time column header to switch the sort direction. Filters, sorting, and the page number are recorded in the current URL.

Execution time is displayed in the local time zone of the browser. Hover over a time to view the relative time. Use the column settings in the upper right corner to adjust the displayed columns, and drag the divider between headers to adjust the column width. Column settings and widths are saved in the current browser. A long Trace ID is truncated. Widen the column or hover over it to view the full ID.

If you cannot find a record, first check the agent attribution and the scope, and then click **Reset Filters**. After the reset, the scope returns to **Root only** and the agent attribution changes to **All**.

## Understanding Execution Status

| Status | Meaning |
| --- | --- |
| Running | No explicit end signal has been received, and the no-update timeout condition has not been met. |
| Success/Normal | A completion signal has been received, and no failed exit of the agent root process has been identified. The list filter uses **Success**, and the details summary may display **Normal**. |
| Failed | AcTrail reported a complete exit record of the agent root process, and the exit code is non-zero. Review the cause based on the error information of the specific node. |
| Timed out | No explicit end signal has been received, and the server has not received collection updates for 10 consecutive minutes. This applies to all agents and collection frameworks. |

**Success** means that the platform determines the execution as complete based on the collected information. It does not mean that the answer is correct or that all tool calls succeed.

A timeout does not automatically terminate the agent, and it is not equivalent to a confirmed execution failure. The status can return to **Running** when new data arrives later, and then changes to a final status after the end signal is received. This fallback rule does not apply to records that have already received an end signal.

The list refreshes every 5 seconds while the page is visible. The details of a running or timed-out execution refresh every 5 seconds by default. You can select 5, 10, 30, or 60 seconds, or pause the refresh and click to refresh immediately. Automatic refresh stops after an explicit end.

## Reading Nodes and Inputs/Outputs

### Prerequisites

You have opened the details page of a trace.

### Procedure

1. At the top, view the trace identifier, status, duration, and token count.
2. In the call tree on the left, select nodes such as Agent, LLM, Tool, and Skill. Langfuse data can also display Chain business steps.
3. Check the start time, duration, and execution order of nodes against the time bar.
4. On the right, view the information of the current node. After selecting an agent, you can view the timeline. Click the summary of a tool event or **View** to open the event details.
5. Click **View all** next to Input or Output to read the complete content. Click **Copy** to copy the complete content. The Input and Output in tool event details also provide separate copy buttons.
6. To view the independent trace of a sub-agent, click the corresponding **Trace** or **View Sub-Trace** button. At the top of the sub-trace, click **Parent** to return.

### Result

The right side displays the input, output, and related metrics of the selected node. The **View all** dialog box expands JSON objects, arrays, and long strings by default, and long content can be scrolled.

For a long trace, the structure and statistics are loaded first, and then the body content is loaded for the selected node. View or copy the content after it finishes loading. This loading method does not reduce the complete trace data in exported files.

**Expand/Collapse** controls sub-agents and lower-level expandable nodes. After collapsing, the root agent and its direct nodes are retained. When there is no deeper level, clicking collapse may appear to have no effect. Hover over a button to view its description.

The platform displays the data that the collector has reported. When a node is missing an input, output, or token count, first verify whether the corresponding collection method reports that field.

## Locating Slow Nodes

### Prerequisites

You have opened the details page of a trace, and the related events have duration data.

### Procedure

1. In the details toolbar, click **Slow nodes only (>60s)**.
2. Set the type, token, or search conditions as needed at the same time.
3. In the filtered results, select an event, view its input and output, and determine the cause of the duration based on tool calls, model rounds, and context.
4. To view other conditions such as `>5s`, first turn off **Slow nodes only (>60s)** and then change the duration condition.

### Result

Event rows are filtered by a duration strictly greater than 60 seconds. For regular events, the duration is the difference between the end time and the start time. For Task events that are associated with a sub-agent, the total duration of that sub-agent is used. Events with a duration of exactly 60 seconds or without duration data are not matched. A slow node indicates a long duration, not an error.

- Agent rows are retained as hierarchical context, so an agent row that remains visible does not necessarily exceed 60 seconds.
- Sub-agents still depend on the display and expansion state of their parent task nodes, so this does not mean that all agents are displayed.
- The number next to the switch counts slow agents, not the slow events visible after filtering.
- After the switch is turned on, the duration condition is fixed at `>60s` and cannot be modified while the switch is on. After it is turned off, the previous duration condition is restored.

## Adding Tags to Records

### Prerequisites

The **User tags** column is displayed in the trace list, or you have opened the details page of the target trace.

### Procedure

1. In the **User tags** column of the list, click **Add Tag** or the plus sign. You can also add tags at the top of the details page.
2. Under **Business** or **Version**, select an existing tag. Click it again to unbind the tag from the record.
3. If no suitable tag exists, select a category and color, enter a name, and create one.

### Result

The selected or newly created tag is bound to the current trace immediately. User tags are suitable for marking business scenarios or versions. System tags come from collected data and are hidden by default. Display them through the column settings when needed.

The trace list does not support filtering by business tag.

## Exporting and Importing Traces

### Prerequisites

For export, you have opened the trace details. For import, you have obtained a Trace Bundle JSON file exported from the platform. A single file must not exceed 50 MB and can contain at most 500 execution nodes.

### Procedure

1. In the details, click **Export Trace** to download the JSON file. Even if a sub-agent is currently open, the export scope still includes the root trace and all its saved sub-agent nodes.
2. To import, click **Import Trace** in the upper right corner of the list and select the JSON file exported from the platform.
3. After the import succeeds, view the original Trace ID, the new Trace ID, and the number of nodes, and then open the import result.

### Result

Imported data belongs to the current user. The original value is retained when the identifier does not conflict. When a conflict occurs, a new identifier is automatically generated and the parent-child relationship is updated.

This file is used to migrate trace and interaction data. It does not contain user tags, evaluation results, intelligent diagnosis reports, or infrastructure associations, and the import does not automatically start an evaluation.

## Next Steps

When you want to use a typical record for regression verification, click **Add to dataset** in the details. You can also select multiple records in the list, click **Add to dataset**, and then create an experiment in Evaluation.

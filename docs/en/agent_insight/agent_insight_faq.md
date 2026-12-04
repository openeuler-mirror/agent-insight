# FAQs

## The Page Cannot Be Accessed

Confirm that `agent-insight.service` is running and that the access address and port are correct. Check the server firewall and the service logs. For specific commands, see [Installation and Maintenance](./agent_insight_installation.md).

`localhost` accessed from a browser refers to the current user terminal. `localhost` in the AcTrail connection command refers to the agent host that runs the command. When the platform is deployed on another machine, use an address of that machine that is reachable.

## No New Trace Appears After the Connection

Check the following in sequence:

1. Whether the connection script displays a successful configuration and whether AcTrail and the `agent-insight.otel-http` plugin instance are running properly.
2. Whether the agent host can access the platform address and port.
3. Whether an agent task has actually been executed. Configuring only the plugin does not produce service data.
4. Whether the current login account corresponds to the API key in the connection command.
5. Whether the time range, agent attribution, main/sub-agent scope, and search conditions of the trace list are correct.

You can use **Reset Filters** to query again. The automatic refresh frequency of the list does not represent the reporting frequency of the collector.

## The Status Still Shows Running or Success After the Task Stops

The platform determines the lifecycle based on collected data. For a record without an end signal, the status changes to **Timed out** after the server receives no updates for 10 consecutive minutes. The status can return to **Running** when new data arrives later. Records that the collector has marked as ended no longer trigger this no-update timeout rule.

**Success** is an execution status that the platform determines based on collected information. It does not mean that the task answer is necessarily correct. When an abnormal termination occurs, review the tool errors, process exit record, and final output together. Do not rely only on the status at the top of the trace.

## Agent Rows Are Still Displayed After Enabling Slow Nodes Only

**Slow nodes only (>60s)** filters event rows. Agent rows are retained as hierarchical context and are not filtered by this switch. Whether a sub-agent is displayed also depends on whether the parent task matches the filter and whether the related levels are expanded. For detailed rules, see [Trace](./agent_insight_trace.md).

## A Tool Has No Output or Tokens Are Empty

First confirm that the task has been executed to the corresponding step and wait for the body content to load. The platform can display only the fields that the collector has reported. An empty field cannot be directly interpreted as no output or no token consumption. Check the AcTrail plugin version and the full request and tool result export configuration, and then check the original task records.

## Copying the Complete Content After Viewing All

Click **View all** next to the Input or Output of the node and use **Copy** in the dialog box after the content is loaded. In the details of a tool timeline event, the input and output also have separate copy buttons. After copying, you can paste the content into a local text editor for verification. Do not rely only on the button prompt.

## The Model Connection Fails

The connection test is initiated by the platform server. Check the server network, Base URL, model name, model API key, and the custom request headers required by the gateway. Enter the model address as described by the service provider. You do not need to enter the complete `/chat/completions` path. The platform ingestion API key cannot replace the model API key.

## The Dataset Has Been Imported but No Evaluation Result Is Generated

A dataset stores samples and reference data and does not automatically run an agent or create an experiment. First collect actual traces, and then select traces and evaluators in an experiment. Match reference answers from the dataset as needed.

## An Evaluator Is Unavailable or the Experiment Evaluation Fails

Evaluators that depend on reference data require all selected traces to have reference answers. Dataset matching uses exact equality of the input text after leading and trailing whitespace is removed. Check punctuation, line breaks, and input content.

An evaluation failure means that the scoring process did not complete normally. It does not mean that the agent received a score of 0. First read the failure reason and fix the model connection or data issue, and then run **Rejudge** for the failed items. For the procedure, see [Running Evaluation Experiments](./agent_insight_experiments.md).

## The Average Score Is Inconsistent with the Situation of Some Samples

The average score includes only results that were evaluated successfully and have numeric scores. Failed, pending, and completed items without numeric scores are not counted as 0. After a manual correction, statistics use the manual score. Check the numbers of completed, failed, and pending items as well as the included count of each evaluator.

## How to Report Issues

In [Agent Insight Issues](https://atomgit.com/openeuler/agent-insight/issues), provide the OS version, the output of `rpm -q agent-insight`, the procedure, the expected result, and the actual result. For trace issues, you can also provide the Trace ID and related logs after masking sensitive information.

Traces, logs, and exported files may contain task inputs, model outputs, and tool content. Before submitting, remove API keys, model keys, accounts, and business-sensitive information.

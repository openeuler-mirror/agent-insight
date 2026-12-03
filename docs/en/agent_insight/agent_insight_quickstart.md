# Quick Start

This chapter uses a simple Linux question-answering task to walk through data collection, trace viewing, and single-result evaluation. For complete parameters and maintenance methods, see the individual feature chapters.

## Prerequisites

- The administrator has installed and started the platform through an RPM package as described in [Installation and Maintenance](./agent_insight_installation.md) and provides an access address.
- The Linux host that runs the target agent has AcTrail and the official `otel-http` plugin.
- If you want to complete an evaluation, the model service address, model name, and required credentials are available.

## Logging In and Connecting

1. Open the platform address and log in with your email address.
2. Open **Configuration > Client Installation** and copy the Linux command for the current account.
3. On the host that runs AcTrail, run the command and complete the configuration as prompted.
4. Confirm that the terminal displays `AcTrail data integration configuration completed`.

The connection script configures data reporting and does not install AcTrail. For the environment requirements and complete procedure for a first connection, see [Logging In and Connecting the Agent](./agent_insight_connection.md).

## Generating and Viewing a Trace

1. Following the usual AcTrail usage, start an agent with `actrailctl launch` and run a task: `How do I view the current working directory in Linux?`.
2. Wait for the agent to answer.
3. On the platform, open **Runtime Observability > Trace Analysis** and select a time range that covers the task.
4. Search for task keywords and open the details of the corresponding record.
5. Check the input, actual output, and execution status. In the call tree, select a node to view the model request or tool call.

The result must correspond to the actual task that you just ran. Existing sample data does not prove that the current connection is successful. If no new record appears, check the account, filters, and reporting configuration as described in [FAQs](./agent_insight_faq.md).

## Registering an Evaluation Model

1. Open **Configuration > Model Registry**, and click **New Model** or **Register your first model**.
2. Enter the provider, Base URL, model name, and model API key.
3. Click **Test Connection & Save**.
4. Click **Set default** for an available model and check **Current Default**.

The connection check is initiated by the platform server and actually calls the model. For detailed field descriptions, see [Registering a Model](./agent_insight_models.md).

## Creating the First Experiment

1. Open **Evaluation > Experiments** and click **New Experiment**.
2. Enter the name `linux-answer-check`, select the main agent that just ran the task, and use **No Variables · Single Group**.
3. Under **Associated Traces**, select only the record that just completed.
4. Under **Expected Answers**, find the record, click **Annotate**, enter `Run the pwd command.`, click **Save**, and confirm that the status changes to **Annotated**.
5. Under **Evaluators**, select **Result Accuracy**.
6. Click **Start Experiment** to open the experiment details.
7. Wait for the evaluation to complete, open the details of the corresponding Case, and read the score and scoring rationale.

Select only one trace and one evaluator for the first experiment so that you can verify that the number of completed items is 1. The score is determined by the model based on the actual answer, and a fixed value is not required. Confirm that the evaluation succeeds, that a scoring rationale exists, and that the rationale matches the actual output.

## Saving a Reusable Sample

If you want to use the task as a sample for subsequent checks, click **Add to dataset** in the trace details, select an existing dataset or create one, check the field mapping, and save it.

Before using an actual output as a reference answer, confirm manually that it is correct. Subsequent experiments can reuse reference answers through **Import and Match from Dataset**. For details, see [Managing Datasets](./agent_insight_datasets.md) and [Running Evaluation Experiments](./agent_insight_experiments.md).

# Running Evaluation Experiments

An experiment combines a batch of collected traces with a set of evaluators to produce a score for each sample. It evaluates actual execution records offline and does not drive the target agent to re-execute tasks. To prepare samples, complete tasks in the agent first and confirm that the traces have been reported.

## Prerequisites

- The evaluation model configuration is complete, and the platform can access the model service.
- The target agent is connected, and corresponding records exist in Trace Analysis.
- If you use evaluators that depend on reference data, reference answers for the corresponding samples are prepared.

## Procedure

1. Open **Evaluation > Experiments** and click **New Experiment**.
2. Under **Experiment Design**, enter the experiment name and select the agent to evaluate. The current experiment type is **No Variables · Single Group**.
3. Under **Associated Traces**, select the records to evaluate in this experiment. Candidate records come from the main traces of the selected agent under the current account and do not include standalone sub-agent traces:
   - You can search by Trace ID or task input and narrow the range by time range and tags.
   - Select the target records. The select-all-across-pages button selects at most 500 records at a time.
   - For the first experiment, select a small number of completed records with complete content so that you can check the results.
4. Under **Expected Answers**, check the inputs and actual outputs:
   - Click **Annotate** for each record, enter the reference output, click **Save**, and confirm that the status changes to **Annotated**. You can also click **Import and Match from Dataset**.
   - Datasets are matched by exact equality of the input text after leading and trailing whitespace is removed. Similarity matching is not performed.
   - Reference answers that have been entered are retained by default. When a dataset contains duplicate inputs, the first valid reference answer is used.
   - If you do not use evaluators that depend on reference data, you can leave reference answers empty.
5. Use **Save as Dataset** as needed to save the annotated reference answers of records with inputs for later reuse.
6. Under **Evaluators**, select one or more preset or custom evaluators. An evaluator that depends on reference data cannot be selected when any sample lacks a reference answer. Hover over it to view the reason, and return to complete the answers.
7. Click **Start Experiment**. The page opens the experiment details and displays the evaluation progress. If the details remain in the draft state, use **Start Execution**.

Expected result: results for the corresponding samples and evaluators appear in the experiment, and the progress displays the numbers of completed, failed, and pending items. The progress counts one evaluation result row for each sample–evaluator pair; a trace that uses two evaluators produces two results.

## Listening Mode

If you need to continuously evaluate subsequent tasks of the same agent, enable **Listening Mode** in the **Associated Traces** step of experiment creation.

- You can select no existing traces and start listening with zero samples.
- The platform automatically adds main traces that the selected agent under the current account starts after listening is enabled and whose execution status is **Success**. If no start time is reported, the time when the trace first enters the database is used. Sub-agent traces are not added separately.
- New traces do not have individual reference answers, so listening mode cannot select evaluators that depend on reference data.
- In the experiment details, click **Stop Listening** and confirm. New traces are no longer added automatically. Evaluations that have started continue to completion, and existing results are retained.

## Viewing and Handling Evaluation Results

### Viewing Overall Results

The experiment details provide the overall average score, the evaluator breakdown, and the Case details.

1. First check the overall progress and confirm whether items are still pending or have failed evaluation.
2. View the overall average score, and use the included/total count of each evaluator to judge the coverage of this evaluation.
3. Under **Case Details**, view the overall, result, and trajectory scores of each sample.
4. Click **Details** to open **Trace Evaluation Details**, and read the evaluation conclusion together with the task input, reference answer, and actual output.
5. Expand an evaluator card to view the scoring points, evidence, and failure reasons.

Statistics include only results that were evaluated successfully and produced numeric scores. Failed, pending, and completed results without numeric scores are not counted as 0 in the average score. Therefore, check both the score and how many items are actually included. A high average score alone does not mean that all samples were evaluated successfully.

### Handling Evaluation Failures

An evaluation failure means that the scoring process did not complete normally. It does not mean that the evaluated agent received a score of 0. Read the error cause, check conditions such as the model connection and the required reference data, and use **Rejudge** after fixing the issue:

- **Rejudge** in the Case details retries the failed evaluation results under that Case.
- In a single-item details page, expand the failed evaluator card and run **Rejudge** for that item.

### Correcting Scores Manually

A completed evaluation result supports **Correct Score**:

1. Expand the target evaluator card and click **Correct Score**.
2. Enter a manual score from 0 to 100 and the required correction reason.
3. Click **Save Correction**.

The machine score is retained, and statistics use the manual score. The page records the person who made the correction, the time, and the reason. You can use **Undo Correction** to restore the machine-assigned score. A re-evaluation clears this manual correction.

### Adding Samples to an Existing Experiment

In the experiment details, click **+ Add Case** to the right of **Case Details**, select other traces, annotate reference answers as needed, and click **Add and Evaluate**. New samples use the evaluators that the experiment has already configured and are evaluated in the background immediately after submission. If a configured evaluator depends on reference answers and a new sample is not annotated, that evaluator does not produce valid scores that can be included in statistics.

## Verifying the First Experiment

1. In the connected agent, execute a task that is easy to check manually, for example, ask `How do I view the current working directory in Linux?`.
2. In **Trace Analysis**, confirm that the task is complete, the input is correct, and the actual output is complete.
3. Create a single-group experiment and select only this trace.
4. Under **Expected Answers**, click **Annotate**, enter `Run the pwd command.`, click **Save**, confirm **Annotated**, and then select **Result Accuracy**. You can also select only **Answer Quality**, which does not depend on reference answers, to verify the connection and process first.
5. Click **Start Experiment**, confirm that the number of completed items in the details becomes 1, and open the details of the Case to view the score and reasons.
6. Compare the evaluator conclusion with the actual output manually. The score is determined by the model and does not need to be a fixed value. First confirm that the evaluation succeeds and has a scoring rationale, and then expand the sample size.

## FAQs

### What Should I Do If the List of Agents to Evaluate Is Empty

Confirm that the agent of the current account is connected and has reported main traces. Go to **Trace Analysis** to view the main traces of the agent, and then return to **New Experiment**. Agents that have only sub-agent traces are not included in the candidate list.

### Can I Start an Experiment with Only a Dataset and No Traces

A regular single-group experiment requires at least one existing trace. A dataset can provide reference answers but does not automatically make an agent run tasks. Listening mode allows the experiment to start with zero samples, but new results appear only after the selected agent reports traces that meet the conditions.

### Does a High Average Score Mean That All Evaluations Succeeded

Do not rely only on the average score. Check the numbers of completed, failed, and pending items as well as the included count of each evaluator. Failed results and results that have not produced scores are not included in the average score.

### Can I Compare Two Models or Two Agent Frameworks in One Experiment

The current entry provides **No Variables · Single Group** experiments. LLM comparison, agent framework comparison, and Skill version comparison are not selectable in the interface for now.

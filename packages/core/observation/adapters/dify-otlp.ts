import type { ObservationValue } from '../interfaces/trace-service';

const services = new Set(['langgenius/dify', 'dify-agent-trajectory']);
const workflowRoots = new Set([
  'core.app.apps.workflow.app_runner.WorkflowAppRunner.run',
  'services.workflow_run_agg.WorkflowRunAgg.run',
]);
export function normalizeDifyOtlpAttributes(name: string, declared: string | undefined, values: Record<string, ObservationValue>) {
  const service = values['service.name'];
  const agentId = values['dify.agent_id'];
  if (declared && declared !== 'dify') {
    if (values['agent_insight.framework'] === 'dify' || values['agent.framework'] === 'dify') {
      values['agent_insight.framework'] = declared;
    }
    return;
  }
  if (!declared && !workflowRoots.has(name) && !(typeof service === 'string' && services.has(service)) &&
      !(typeof agentId === 'string' && agentId.trim())) return;

  values['agent_insight.framework'] = 'dify';
  const operation = values['gen_ai.operation.name'];
  if (operation == null && values['node.type'] === 'llm') values['gen_ai.operation.name'] = 'chat';
  if (operation == null && values['node.type'] === 'tool') values['gen_ai.operation.name'] = 'execute_tool';

  const input = values['input.value'];
  const output = values.final_result ?? values['output.value'];
  if (values.input == null && typeof input === 'string') values.input = input;
  if (values.output == null && typeof output === 'string') values.output = output;
  for (const key of ['input_tokens', 'output_tokens', 'total_tokens']) {
    const count = values['gen_ai.aggregated_usage.' + key];
    const usageKey = 'gen_ai.usage.' + key;
    if (values[usageKey] == null && (typeof count === 'number' || typeof count === 'string')) values[usageKey] = count;
  }
}

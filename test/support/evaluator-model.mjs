/** OpenAI-compatible model frames for native evaluator tool calls and final scores. */
export function evaluatorResponse(value) {
  const delta = value.tool_calls ? { role: 'assistant', content: null, ...value }
    : { role: 'assistant', content: JSON.stringify(value) };
  const finish = value.tool_calls ? 'tool_calls' : 'stop';
  return [delta, {}].map((part, i) => 'data: ' + JSON.stringify({
    id: 'evaluation-fixture', object: 'chat.completion.chunk', model: 'fixture',
    choices: [{ index: 0, delta: part, finish_reason: i ? finish : null }],
    ...(i && { usage: { prompt_tokens: 32, completion_tokens: 18, total_tokens: 50 } }),
  }) + '\n\n').join('') + 'data: [DONE]\n\n';
}

export function skillCall(operation, skill, path) {
  return { tool_calls: [{ index: 0, id: 'call_' + operation, type: 'function',
    function: { name: 'platform_' + operation + '_skill', arguments: JSON.stringify({ skill, path }) } }] };
}

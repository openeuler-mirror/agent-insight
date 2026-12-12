import type { AgentRuntimeProvider, AgentRuntimeInput, AgentRuntimeTool } from '..';
import type { CallContext } from '../../common/context/call-context';
import { ApplicationError } from '../../common/errors/runtime';
import type { Logger } from '../../common/logging/logger';

const failure = (code: string, cause?: unknown) => new ApplicationError({ code, category: 'upstream-failure',
  safeMessage: 'The platform Agent could not complete the task.', retryable: true }, { cause });

async function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw failure('AGENT_RUNTIME_CANCELLED');
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(failure('AGENT_RUNTIME_CANCELLED'));
    signal.addEventListener('abort', abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const maximumTimeoutMs = 60 * 60_000;

export function createToolAgentRuntime(options: {
  complete(context: CallContext, prompt: string, model?: string, generation?: { readOnly: boolean; concise?: boolean }): Promise<{ text: string } | undefined>;
  logger: Logger;
  instanceId: string;
  tools?: readonly AgentRuntimeTool[];
}): AgentRuntimeProvider {
  return {
    key: 'platform-tool-agent', version: '1', maximumTimeoutMs,
    async run(context, input: AgentRuntimeInput) {
      const availableTools = [...(input.tools ?? []), ...(options.tools ?? [])];
      if (input.agentKey !== 'platform-tool-agent' || !input.tools?.length || availableTools.some(tool => !/^[a-z_]{1,32}$/.test(tool.name)) ||
        new Set(availableTools.map(tool => tool.name)).size !== availableTools.length ||
        !input.prompt.trim() || input.inputs?.length ||
        !Number.isSafeInteger(input.timeoutMs ?? 120_000) || (input.timeoutMs ?? 120_000) < 1 || (input.timeoutMs ?? 120_000) > maximumTimeoutMs)
        throw failure('AGENT_RUNTIME_INPUT_INVALID');
      const signal = AbortSignal.any([...(context.signal ? [context.signal] : []), AbortSignal.timeout(input.timeoutMs ?? 120_000)]);
      const owner = { ...context, signal };
      const tools = new Map(availableTools.map(tool => [tool.name, tool]));
      const instructions = [input.system, input.prompt,
        'Tool protocol: every reply must be one tool-call JSON object with a top-level string field "tool" and its arguments at the same level. No Markdown fences. Never return artifact JSON directly: save it using the write tool.',
        ...availableTools.map(tool => tool.name + ': ' + tool.description + (tool.inputSchema ? ' ' + JSON.stringify(tool.inputSchema) : '')),
        'delegate: {"tool":"delegate","task":"independent bounded search with evidence paths and scope"}. Use tasks:[...] for up to four parallel independent searches. Independent contexts have read-only tools and cannot delegate.',
        'done: {"tool":"done","answer":"concise result"}. The coordinator must complete the required verification tool before finishing.',
      ].join('\n');
      let totalTurns = 0;
      let verified = false;
      async function drive(task: string, readOnly: boolean): Promise<string> {
        const history: string[] = [];
        let failures = 0;
        let protocolFailures = 0;
        let truncationRetries = 0;
        for (let turn = 0; turn < (readOnly ? 36 : 180); turn++) {
          signal.throwIfAborted();
          if (++totalTurns > 300) throw failure('AGENT_RUNTIME_TURN_LIMIT');
          const prompt = instructions + '\nTask: ' + task + (readOnly ? '\nIndependent read-only context; return evidence and conclusions via done.' : '') +
            '\nTool history:\n' + history.join('\n');
          if (Buffer.byteLength(prompt) > 512 * 1024) throw failure('AGENT_RUNTIME_CONTEXT_LIMIT');
          let response: {text:string} | undefined;
          try { response = await cancellable(options.complete(owner, prompt, input.model, { readOnly, ...(truncationRetries && {concise:true}) }), signal); }
          catch (error) {
            if(signal.aborted || !(error instanceof ApplicationError) || error.definition.code !== 'MODEL_COMPLETION_TRUNCATED' || truncationRetries >= 1) throw error;
            truncationRetries++;
            options.logger.log('warn','Agent model output truncated; retrying concisely',{requestId:context.requestId,module:'agent-runtime',instanceId:options.instanceId,code:error.definition.code},{operation:'agent.completion.retry',attempt:truncationRetries});
            await input.onEvent?.({kind:'tool',name:'unknown',status:'rejected',code:error.definition.code});
            history.push(JSON.stringify({error:error.definition.code,message:'The last response exceeded the output limit and no tool was executed. Return one concise tool-call JSON object. Split large artifacts into bounded writes and edits. Keep your reasoning and conclusions concise.'}));
            continue;
          }
          if (!response) throw new ApplicationError({ code: 'DIAGNOSIS_MODEL_REQUIRED', category: 'unavailable',
            safeMessage: 'Configure a platform model before starting diagnosis.', retryable: false });
          let action: Record<string, unknown>;
          try {
            action = JSON.parse(response.text);
            if (!action || typeof action !== 'object' || Array.isArray(action) || typeof action.tool !== 'string')
              throw failure('AGENT_RUNTIME_MODEL_OUTPUT_INVALID');
          } catch (cause) {
            const error = failure('AGENT_RUNTIME_MODEL_OUTPUT_INVALID', cause);
            options.logger.log('warn', 'Agent model protocol rejected', { requestId: context.requestId, module: 'agent-runtime', instanceId: options.instanceId,
              code: error.definition.code }, { error, operation: 'agent.protocol.retry', attempt: protocolFailures + 1 });
            await input.onEvent?.({ kind: 'tool', name: 'unknown', status: 'rejected', code: error.definition.code });
            if (++protocolFailures >= 3) throw error;
            history.push(JSON.stringify({ error: error.definition.code,
              message: 'Your last response was rejected. Return exactly one tool-call JSON object, e.g. {"tool":"read","path":"scan-index.txt"}. The top-level tool field is required. Save candidate or report arrays through {"tool":"write","path":"candidates.json","content":"JSON text"}; do not return them directly. No tool from your rejected response was executed.' }));
            continue;
          }
          protocolFailures = 0;
          let output: unknown;
          try {
            if (action.tool === 'done') {
              if (!readOnly && !verified) throw failure('AGENT_RUNTIME_VERIFICATION_REQUIRED');
              return typeof action.answer === 'string' ? action.answer : '';
            }
            if (action.tool === 'delegate' && !readOnly) {
              const tasks = Array.isArray(action.tasks) ? action.tasks : [action.task];
              if (tasks.length < 1 || tasks.length > 4 || !tasks.every(task => typeof task === 'string' && task.length > 0 && task.length <= 12000)) throw failure('AGENT_RUNTIME_TOOL_REJECTED');
              output = tasks.length === 1 ? await drive(tasks[0], true) : await Promise.all(tasks.map(task => drive(task, true)));
            } else {
              const tool = tools.get(action.tool);
              if (!tool || (readOnly && !tool.readOnly)) throw failure('AGENT_RUNTIME_TOOL_REJECTED');
              const result = await cancellable(tool.invoke(owner, action, { readOnly }), signal);
              output = result.output;
              if (result.completed && !readOnly) { verified = true; return 'verified'; }
            }
            options.logger.log('debug', 'Agent tool completed', { requestId: context.requestId, module: 'agent-runtime', instanceId: options.instanceId },
              { operation: 'agent.tool.' + (tools.has(action.tool) ? action.tool : 'delegate'), count: totalTurns });
            await input.onEvent?.({ kind: 'tool', name: action.tool, status: 'completed' });
            failures = 0;
          } catch (cause) {
            if (signal.aborted) throw cause;
            if (++failures >= 3) throw failure('AGENT_RUNTIME_REPEATED_TOOL_FAILURE', cause);
            const rejectedCode = cause instanceof ApplicationError ? cause.definition.code : 'AGENT_RUNTIME_TOOL_REJECTED';
            options.logger.log('warn', 'Agent tool rejected', { requestId: context.requestId, module: 'agent-runtime', instanceId: options.instanceId,
              code: rejectedCode }, { error: cause, operation: 'agent.tool.retry', attempt: failures });
            await input.onEvent?.({ kind: 'tool', name: tools.has(action.tool) ? action.tool : 'unknown', status: 'rejected', code: rejectedCode });
            output = cause instanceof ApplicationError ? { error: cause.definition.code, message: cause.definition.safeMessage }
              : { error: 'AGENT_RUNTIME_TOOL_REJECTED' };
          }
          const receipt = JSON.stringify({ action, output });
          if (receipt.length > 64_000) throw failure('AGENT_RUNTIME_TOOL_OUTPUT_LIMIT');
          history.push(receipt);
        }
        throw failure('AGENT_RUNTIME_TURN_LIMIT');
      }
      try { return { text: await drive('Complete the task described above.', false), artifacts: [] }; }
      catch (cause) {
        if (signal.aborted && !context.signal?.aborted) throw failure('AGENT_RUNTIME_TIMEOUT', cause);
        throw cause;
      }
    },
  };
}

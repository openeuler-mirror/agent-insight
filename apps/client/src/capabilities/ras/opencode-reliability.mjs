import { nativeEvents, startOpenCode } from './opencode-native-session.mjs';
import { createThinkingLoopDetector } from './opencode-thinking-loop.mjs';

const failure = reason => new Error('OPENCODE_FAULT_' + reason);

function describeFault(sessionId, clientId, event, judgment) {
  const messageId = event.data.assistantMessageID;
  const partId = `${messageId}:reasoning:${event.data.ordinal}`;
  const traceAnchor = { message_id: messageId, part_id: partId, channel: 'reasoning' };
  const common = { taskId: sessionId, framework: 'opencode', anomalyKind: judgment.kind, severity: 'critical',
    actionTypes: 'abort_stream', rasSessionKey: sessionId };
  const payload = { trace_anchor: traceAnchor, client_id: clientId, native_event_id: event.id };
  return {
    messageId, partId,
    anomaly: { ...common, type: 'anomaly', ts: event.created, deliveryId: `${sessionId}:thinking-loop`,
      summary: 'Repeated reasoning detected', payload: { ...payload, occurrence_count: judgment.count, actions: [{ type: 'abort_stream' }] } },
    action(ts) {
      return { ...common, type: 'action_result', ts: Math.max(event.created, ts), deliveryId: `${sessionId}:interrupt`,
        summary: 'OpenCode interrupted the active session', payload: { ...payload, action: 'abort_stream', ok: true,
          phase: 'terminating', channel: 'session.interrupt' } };
    },
  };
}

function nativeInteractions(messages) {
  return messages.filter(item => ['user', 'assistant'].includes(item.type)).flatMap(item => {
    const parts = (item.content ?? []).filter(part => ['text', 'reasoning'].includes(part.type));
    const content = item.type === 'user' ? item.text : parts.map(part => part.text).join('\n');
    return typeof content === 'string' && content.trim() ? [{ role: item.type, content: content.slice(0, 16_384) }] : [];
  }).slice(-4);
}

export async function runOpenCodeFault(options, config, clientId, signal) {
  const server = startOpenCode(options.binary, options.workspace, signal);
  const { request } = server;
  try {
    const model = options.model && /^(?<providerID>[A-Za-z0-9_-]+)\/(?<id>[^#\s]+)(?:#(?<variant>[^\s]+))?$/.exec(options.model);
    if (options.model && !model) throw failure('MODEL_INVALID');
    const { data: session } = await (await request('/session', { title: 'Reliability trial', agent: options.agent,
      model: model?.groups, location: { directory: options.workspace } })).json();
    if (!/^ses_[A-Za-z0-9_-]+$/.test(session?.id)) throw failure('SESSION_INVALID');
    const id = session.id;
    const path = '/session/' + id;
    const events = nativeEvents(await request('/event'));
    const detectors = new Map();
    let fault;
    let action;
    let terminal;
    await (await request(path + '/prompt', { text: options.prompt })).json();
    for await (const event of events) {
      if (event.data.sessionID !== id) continue;
      if (['session.execution.interrupted', 'session.execution.succeeded', 'session.execution.failed'].includes(event.type)) {
        terminal = event;
        break;
      }
      if (fault || event.type !== 'session.reasoning.delta' || typeof event.data.delta !== 'string' ||
          typeof event.data.assistantMessageID !== 'string' || !Number.isSafeInteger(event.data.ordinal)) continue;
      const part = `${event.data.assistantMessageID}:${event.data.ordinal}`;
      if (!detectors.has(part)) {
        if (detectors.size >= 128) throw failure('REASONING_PARTS_TOO_LARGE');
        detectors.set(part, createThinkingLoopDetector(config));
      }
      const judgment = detectors.get(part)(event.data.delta);
      if (!judgment) continue;
      fault = describeFault(id, clientId, event, judgment);
      const { interrupted } = await (await request(path + '/interrupt?resume=false', undefined, 'POST')).json();
      if (interrupted !== true) throw failure('INTERRUPT_NOT_ACKNOWLEDGED');
      action = fault.action(Date.now());
    }
    const interrupted = terminal?.type === 'session.execution.interrupted';
    if ((fault && !interrupted) || (!fault && terminal?.type !== 'session.execution.succeeded')) {
      throw failure('TERMINAL_STATE_UNEXPECTED');
    }
    const { data: messages } = await (await request(path + '/context')).json();
    const interactions = nativeInteractions(messages);
    if (!fault && !interactions.some(message => message.role === 'assistant')) throw failure('OUTPUT_MISSING');
    const marker = { source: 'opencode', type: terminal.type, ts: terminal.created, sessionId: id, clientId,
      nativeEventId: terminal.id, agent_execution_status: interrupted ? 'interrupted' : 'succeeded',
      ...(fault && { messageId: fault.messageId, partId: fault.partId, termination_reason: 'fault_intercepted' }) };
    return { sessionTaskId: id, sessionAligned: true, faultActivated: !!fault, interactions, markers: [marker],
      ...(fault && { rasEvents: [fault.anomaly, action], judge: { outcome: 'intercepted', faultContainmentStatus: 'contained',
        reason: 'After repeated reasoning was detected, OpenCode acknowledged the interrupt and emitted the interrupted terminal event for the same session.' } }) };
  } finally {
    await server.close();
  }
}

import { randomUUID } from 'node:crypto';

const orders = new Map([['A-1024', '已发货']]);
const orderId = 'A-1024';
const startedAt = new Date().toISOString();
const status = orders.get(orderId);
const finishedAt = new Date().toISOString();
const executionId = randomUUID();
const taskId = randomUUID();

const bundle = {
  format: 'agent-insight.trace-bundle',
  version: 1,
  exportedAt: finishedAt,
  rootExecutionId: executionId,
  executions: [{
    execution: {
      id: executionId, taskId, timestamp: startedAt,
      agentName: '订单助手', query: `查询订单 ${orderId}`, finalResult: status,
      isSubagent: false, skills: [], invokedSkills: [], observedAgents: [],
    },
    session: {
      taskId, startTime: startedAt, endTime: finishedAt,
      interactions: [{ role: 'tool', name: 'lookup_order', content: status }],
    },
  }],
};

console.log(JSON.stringify(bundle, null, 2));

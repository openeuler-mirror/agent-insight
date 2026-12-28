import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTraceImport } from '../../../../packages/core/observation/application/trace-input';
import { indexedExecutions } from '../../../../packages/core/observation/application/indexed-observation';
import { matchesExecution, summarizeTraceList } from '../../../../packages/core/observation/application/observation-browser-query';

test('evaluation host filtering uses the reported device instead of assuming the submitting machine or matching the prompt', () => {
  const execution = (attributes: Record<string,string>) => {
    const {spans} = parseTraceImport({format:'agent-insight.trace-bundle', version:1, rootExecutionId:'x',
      executions:[{ execution:{id:'x', agentName:'orders', framework:'opencode', query:'qa-1', timestamp:new Date().toISOString(), ...attributes},
        session:{interactions:[]} }]}, 'example');
    return indexedExecutions({ spans, traceId:spans[0].traceId, revision:'1' } as Parameters<typeof indexedExecutions>[0])[0];
  };
  const first = execution({hostname:'qa-1'});
  const second = execution({'device.id':'test-host'});
  const third = execution({});
  assert.equal(first.traceHost, 'qa-1');
  assert.equal(second.traceHost, 'test-host');
  assert.equal(third.traceHost, undefined);
  const rows = [first,second,third];
  assert.deepEqual(rows.filter(row => matchesExecution(row, {agentName:'orders',traceHost:'qa-1'})), [first]);
  assert.deepEqual(summarizeTraceList(rows,true).filterOptions?.hosts, ['qa-1','test-host']);
});

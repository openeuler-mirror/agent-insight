import assert from 'node:assert/strict';
import test from 'node:test';
import { createThinkingLoopDetector } from '../../../../apps/client/src/capabilities/ras/opencode-thinking-loop.mjs';

const settings = {
  enabled: true,
  detectors: { llm_thinking_loop: {
    enabled: true, detection_start_chars: 200, window_max_chars: 400,
    loop_repeat_threshold: 3, similar_clause_sim_threshold: .95,
  } },
};
const clauses = [
  'First, I should verify the complete order history before deciding how to classify this request.',
  'First I should verify the complete order history before deciding how to classify this request now.',
  'First, I should verify the complete order history before deciding how to classify this new request.',
];

test('detects near-duplicate completed reasoning clauses across streaming chunks', () => {
  const scan = createThinkingLoopDetector(settings);
  assert.equal(scan(clauses[0]), undefined);
  assert.equal(scan(' ' + clauses[1] + ' ' + clauses[2].slice(0, 20)), undefined);
  assert.deepEqual(scan(clauses[2].slice(20)), { kind: 'llm_thinking_loop', count: 3 });
});

test('leaves disabled detection, distinct clauses and separate reasoning streams alone', () => {
  const disabled = createThinkingLoopDetector({ ...settings, enabled: false });
  assert.equal(disabled(clauses.join(' ')), undefined);
  const scan = createThinkingLoopDetector(settings);
  assert.equal(scan('Review the order history for the original purchase details. Verify whether the ticket gives a valid customer reference. The warehouse only publishes the manifest once a shipment is confirmed. Repeat the procedure three days after the account is credited.'), undefined);
  for (const clause of clauses) assert.equal(createThinkingLoopDetector(settings)(clause), undefined);
});

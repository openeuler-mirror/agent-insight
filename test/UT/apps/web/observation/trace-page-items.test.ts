import assert from 'node:assert/strict';
import test from 'node:test';
import { tracePageItems } from '../../../../../apps/web/src/lib/observation/trace-page-items';

test('Trace page 5 of 11 keeps both gaps distinct from page buttons', () => {
  assert.deepEqual(tracePageItems(5, 11), [1, 'left-gap', 4, 5, 6, 'right-gap', 11]);
});

test('pagination keys remain unique and the current page appears once across all window transitions', () => {
  for (const last of [1, 2, 7, 8, 11, 51]) {
    for (let page = 1; page <= last; page++) {
      const items = tracePageItems(page, last);
      assert.equal(new Set(items.map(String)).size, items.length);
      const numbers = items.filter(value => typeof value === 'number');
      assert.equal(numbers[0], 1);
      assert.equal(numbers.at(-1), last);
      assert.equal(numbers.filter(value => value === page).length, 1);
      assert.ok(numbers.every((value, i) => i === 0 || value > numbers[i - 1]));
      if (last <= 7) assert.equal(items.length, last);
    }
  }
});

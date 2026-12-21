import assert from 'node:assert/strict';
import { test } from 'node:test';
import { metricChartData } from '../../../../../apps/web/src/lib/modules/observation/metric-chart';

test('time-series charts preserve irregular spacing and break lines for missing readings', () => {
  const chart = metricChartData([
    { at: 1, label: 'first', values: { a: 1, b: 0 } },
    { at: 2, label: 'missing', values: { a: null, b: 2 } },
    { at: 5, label: 'last', values: { a: 2, b: 3 } },
  ], [{ key: 'a' }, { key: 'b' }]);

  assert.deepEqual(chart.points.map(point => point.x), [0, 25, 100]);
  assert.equal(chart.nearestIndex(22), 1);
  assert.equal(chart.nearestIndex(95), 2);
  assert.deepEqual(chart.series[0].segments.map(segment => segment.map(point => point.value)), [[1], [2]]);
  assert.deepEqual(chart.series[1].segments.map(segment => segment.map(point => point.value)), [[0, 2, 3]]);
});

test('stacked bars and a fixed axis ceiling share geometry with point tooltips', () => {
  const chart = metricChartData([
    { at: 1, label: 'one', values: { ok: 2, failed: 3, line: 10 } },
  ], [{ key: 'ok', bar: true }, { key: 'failed', bar: true }, { key: 'line' }], 100);

  assert.equal(chart.points[0].x, 50);
  assert.equal(chart.yMax, 100);
  assert.deepEqual(chart.series[0].segments[0][0], { x: 50, y: 98, y0: 100, value: 2 });
  assert.deepEqual(chart.series[1].segments[0][0], { x: 50, y: 95, y0: 98, value: 3 });
  assert.deepEqual(chart.series[2].segments[0][0], { x: 50, y: 90, y0: 100, value: 10 });
});

test('mixed-unit charts scale call bars and a latency line on independent axes', () => {
  const chart = metricChartData([
    { at: 1, label: 'first', values: { calls: 12, latency: 240 } },
    { at: 2, label: 'second', values: { calls: 20, latency: null } },
  ], [{ key: 'calls', bar: true }, { key: 'latency', axis: 'right' }]);

  assert.equal(chart.yMax, 20);
  assert.equal(chart.rightYMax, 300);
  assert.deepEqual(chart.series[0].segments[0][0], { x: 0, y: 40, y0: 100, value: 12 });
  assert.deepEqual(chart.series[1].segments[0], [{ x: 0, y: 20, y0: 100, value: 240 }]);
});

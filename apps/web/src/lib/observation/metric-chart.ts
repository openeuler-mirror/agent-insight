export interface MetricChartPoint {
  at: number;
  label: string;
  values: Readonly<Record<string, number | null | undefined>>;
}

interface MetricChartSeries {
  key: string;
  bar?: boolean;
  axis?: 'left' | 'right';
}

interface PlottedValue {
  x: number;
  y: number;
  y0: number;
  value: number;
}

function validValue(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function axisMaximum(points: readonly MetricChartPoint[], definitions: readonly MetricChartSeries[], ceiling?: number) {
  const maximum = points.reduce((highest, point) => {
    let stack = 0;
    for (const { key, bar } of definitions) {
      const value = point.values[key];
      if (!validValue(value)) continue;
      if (bar) stack += value;
      else highest = Math.max(highest, value);
    }
    return Math.max(highest, stack);
  }, 0);
  const magnitude = maximum ? 10 ** Math.floor(Math.log10(maximum)) : 1;
  return Math.max(ceiling ?? 0, Math.ceil(maximum / magnitude) * magnitude) || 1;
}

export function metricChartData(
  samples: readonly MetricChartPoint[], definitions: readonly MetricChartSeries[], ceiling?: number,
) {
  const ordered = [...samples].sort((left, right) => left.at - right.at);
  const earliest = ordered[0]?.at ?? 0;
  const duration = (ordered.at(-1)?.at ?? 0) - earliest;
  const points = ordered.map(point => ({ ...point, x: duration ? 100 * (point.at - earliest) / duration : 50 }));
  const left = definitions.filter(series => series.axis !== 'right');
  const right = definitions.filter(series => series.axis === 'right');
  const yMax = axisMaximum(points, left, ceiling);
  const rightYMax = right.length ? axisMaximum(points, right) : undefined;
  const stackBases = { left: points.map(() => 0), right: points.map(() => 0) };
  const series = definitions.map(definition => {
    const axis = definition.axis ?? 'left';
    const bases = stackBases[axis];
    const maximum = axis === 'right' ? rightYMax ?? 1 : yMax;
    const projectY = (value: number) => 100 - value / maximum * 100;
    const segments: PlottedValue[][] = [];
    let current: PlottedValue[] | undefined;
    points.forEach((point, index) => {
      const value = point.values[definition.key];
      if (!validValue(value)) {
        current = undefined;
        return;
      }
      const base = definition.bar ? bases[index] : 0;
      if (definition.bar) bases[index] += value;
      if (!current) {
        current = [];
        segments.push(current);
      }
      current.push({ x: point.x, y: projectY(base + value), y0: projectY(base), value });
    });
    return { ...definition, segments };
  });
  function nearestIndex(x: number) {
    return points.reduce((best, point, index) =>
      best < 0 || Math.abs(point.x - x) < Math.abs(points[best].x - x) ? index : best, -1);
  }

  return { points, series, yMax, rightYMax, nearestIndex };
}

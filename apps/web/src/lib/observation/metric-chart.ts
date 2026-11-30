export interface MetricChartPoint {
  at: number;
  label: string;
  values: Readonly<Record<string, number | null | undefined>>;
}

interface MetricChartSeries {
  key: string;
  bar?: boolean;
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

export function metricChartData(
  samples: readonly MetricChartPoint[], definitions: readonly MetricChartSeries[], ceiling?: number,
) {
  const ordered = [...samples].sort((left, right) => left.at - right.at);
  const earliest = ordered[0]?.at ?? 0;
  const duration = (ordered.at(-1)?.at ?? 0) - earliest;
  const points = ordered.map(point => ({ ...point, x: duration ? 100 * (point.at - earliest) / duration : 50 }));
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
  const yMax = Math.max(ceiling ?? 0, Math.ceil(maximum / magnitude) * magnitude) || 1;
  const projectY = (value: number) => 100 - value / yMax * 100;
  const stackBases = points.map(() => 0);
  const series = definitions.map(definition => {
    const segments: PlottedValue[][] = [];
    let current: PlottedValue[] | undefined;
    points.forEach((point, index) => {
      const value = point.values[definition.key];
      if (!validValue(value)) {
        current = undefined;
        return;
      }
      const base = definition.bar ? stackBases[index] : 0;
      if (definition.bar) stackBases[index] += value;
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

  return { points, series, yMax, nearestIndex };
}

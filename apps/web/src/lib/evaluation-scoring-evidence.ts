export interface ScoringPoint {
  readonly label: string;
  readonly labelKey?: string;
  readonly score?: number;
  readonly maximum?: number;
  readonly deduction?: number;
  readonly justification?: string;
  readonly suggestion?: string;
  readonly status?: 'covered' | 'partial' | 'missing';
  readonly skillAttributable?: boolean;
  readonly anchors?: string[];
  readonly evidence?: unknown;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap(item => text(item) ?? []) : [];
}

function recordedPoints(entries: unknown[]): ScoringPoint[] {
  return entries.flatMap(entry => {
    const row = object(entry);
    const label = text(row?.label);
    if (!row || !label) return [];
    const score = number(row.score);
    const maximum = number(row.maximum) ?? number(row.maxScore);
    const deduction = number(row.deduction);
    const justification = text(row.justification) ?? text(row.reason) ?? text(row.explanation);
    const suggestion = text(row.suggestion);
    const status = row.status === 'covered' || row.status === 'partial' || row.status === 'missing' ? row.status : undefined;
    const anchors = strings(row.anchors);
    return [{
      label, ...(score !== undefined && { score }), ...(maximum !== undefined && { maximum }),
      ...(deduction !== undefined && { deduction }), ...(justification && { justification }), ...(suggestion && { suggestion }),
      ...(status && { status }), ...(row.skillAttributable === true && { skillAttributable: true }),
      ...(anchors.length > 0 && { anchors }), ...(row.evidence !== undefined && { evidence: row.evidence }),
    }];
  });
}

export function scoringPoints(raw: unknown): ScoringPoint[] {
  const record = object(raw);
  if (!record) return [];
  if (Array.isArray(record.points)) return recordedPoints(record.points);
  if (record.metric === 'Exact Match' && Array.isArray(record.candidates)) {
    return record.candidates.flatMap(entry => {
      const item = object(entry);
      if (!item || typeof item.raw !== 'string' || typeof item.matched !== 'boolean') return [];
      return [{
        label: item.raw, status: item.matched ? 'covered' : 'missing',
        evidence: { candidate: item.normalized, output: record.normalizedOutput },
      }];
    });
  }
  if (record.metric === 'ROUGE') {
    return Object.entries({ rouge1: 'ROUGE-1', rouge2: 'ROUGE-2', rougeL: 'ROUGE-L' }).flatMap(([key, label]) => {
      const evidence = object(record[key]);
      const f1 = number(evidence?.f1);
      return f1 === undefined || f1 < 0 || f1 > 1 ? [] : [{
        label, score: Math.round(f1 * 1000) / 10, maximum: 100, evidence,
      }];
    });
  }
  if (record.metric === 'Entity F1') {
    if (typeof record.parseError === 'string') return [{
      label: '', labelKey: 'invalidOutput', status: 'missing', justification: record.parseError,
    }];
    const falsePositives = strings(record.falsePositives);
    const falseNegatives = strings(record.falseNegatives);
    return [
      { labelKey: 'precision', score: number(record.precision), evidence: falsePositives },
      { labelKey: 'recall', score: number(record.recall), evidence: falseNegatives },
      { labelKey: 'f1', score: number(record.f1) },
    ].flatMap(row => row.score === undefined ? [] : [{ ...row, label: '', maximum: 100 }]);
  }
  return [];
}

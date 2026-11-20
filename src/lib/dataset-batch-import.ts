/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { DatasetCase, DatasetKind } from '@/lib/agent-dataset-model';
import { createEmptyCase } from '@/lib/agent-dataset-model';

function strVal(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return '';
}

function pickEvaluatorContextValues(obj: Record<string, unknown>): Record<string, unknown> {
  const nested = obj.values;
  const values = nested && typeof nested === 'object' && !Array.isArray(nested)
    ? { ...(nested as Record<string, unknown>) }
    : {};

  for (const key of ['available_tools', 'available_skills'] as const) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) values[key] = obj[key];
  }

  return values;
}

/** 按常见字段名抽取输入与期望输出（含 UI 示例里的 output） */
export function pickInputOutput(obj: Record<string, unknown>): { input: string; expectedOutput: string; trajectory: string } {
  const inputKeys = ['input', 'question', 'prompt', '用户输入', 'query'];
  const outKeys = [
    'expected_output',
    'expectedOutput',
    'reference_output',
    'output',
    'answer',
    'expected',
    '参考答案',
    '预期输出',
  ];
  const trajKeys = ['trajectory', 'trace', 'agent_trace'];

  let input = '';
  for (const k of inputKeys) {
    if (k in obj) {
      input = strVal(obj[k]).trim();
      if (input) break;
    }
  }

  let expectedOutput = '';
  for (const k of outKeys) {
    if (k in obj) {
      expectedOutput = strVal(obj[k]).trim();
      if (expectedOutput) break;
    }
  }

  let trajectory = '';
  for (const k of trajKeys) {
    if (k in obj) {
      const t = strVal(obj[k]);
      if (t.trim()) {
        trajectory = typeof obj[k] === 'object' ? JSON.stringify(obj[k], null, 0) : t.trim();
        break;
      }
    }
  }

  return { input, expectedOutput, trajectory };
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let inQuotes = false;
  let closedQuote = false;
  const finishRow = () => {
    if (row.length || value.trim() || closedQuote) rows.push([...row, value.trim()]);
    row = [];
    value = '';
    closedQuote = false;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
        closedQuote = true;
      } else {
        value += char;
      }
    } else if (char === ',') {
      row.push(value.trim());
      value = '';
      closedQuote = false;
    } else if (char === '\n' || char === '\r') {
      finishRow();
      if (char === '\r' && text[i + 1] === '\n') i++;
    } else if (char === '"') {
      if (value.trim() || closedQuote) throw new Error('CSV 引号格式错误');
      value = '';
      inQuotes = true;
    } else if (closedQuote) {
      if (char.trim()) throw new Error('CSV 引号格式错误');
    } else {
      value += char;
    }
  }
  if (inQuotes) throw new Error('CSV 引号未闭合');
  finishRow();
  return rows;
}

export type BatchImportParseResult = {
  cases: DatasetCase[];
  skippedEmpty: number;
  message?: string;
};

/**
 * 从 JSON 数组或对象解析为数据项（轨迹集会读 trajectory 等字段）。
 */
export function parseBatchJson(text: string, datasetKind: DatasetKind): BatchImportParseResult {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { cases: [], skippedEmpty: 0, message: '内容为空' };
  }

  let root: unknown;
  try {
    root = JSON.parse(trimmed);
  } catch {
    return { cases: [], skippedEmpty: 0, message: 'JSON 解析失败，请检查括号与引号是否闭合' };
  }

  const rows = Array.isArray(root) ? root : [root];
  const cases: DatasetCase[] = [];
  let skippedEmpty = 0;

  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      skippedEmpty++;
      continue;
    }
    const obj = row as Record<string, unknown>;
    const { input, expectedOutput, trajectory } = pickInputOutput(obj);
    if (!input && !expectedOutput) {
      skippedEmpty++;
      continue;
    }
    const base = createEmptyCase();
    cases.push({
      ...base,
      input,
      expectedOutput,
      trajectory: datasetKind === 'trajectory' ? trajectory : '',
      evaluationFocus: strVal(obj.evaluationFocus ?? obj.evaluation_focus).trim(),
      tags: Array.isArray(obj.tags)
        ? obj.tags.map(t => String(t).trim()).filter(Boolean)
        : [],
      values: pickEvaluatorContextValues(obj),
    });
  }

  if (cases.length === 0) {
    return {
      cases: [],
      skippedEmpty,
      message: '未解析到有效行：需要至少包含 input 与 expected_output（或 output 等别名）字段',
    };
  }

  return { cases, skippedEmpty };
}

/** 表头别名 → 列角色 */
function normalizeHeader(h: string): 'input' | 'expected' | 'trajectory' | 'ignore' {
  const x = h.replace(/^\uFEFF/, '').trim().toLowerCase();
  if (/^input$|问题|输入|prompt|question|query/.test(x)) return 'input';
  if (/expected_output|expectedoutput|reference_output|预期|输出|answer|参考答案|^output$/.test(x)) return 'expected';
  if (/trajectory|trace|轨迹/.test(x)) return 'trajectory';
  return 'ignore';
}

/**
 * CSV：首行可为表头；无表头时按列顺序 input, expected_output [, trajectory]。
 */
export function parseBatchCsv(text: string, datasetKind: DatasetKind): BatchImportParseResult {
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { cases: [], skippedEmpty: 0, message: '内容为空' };
  }

  let rows: string[][];
  try {
    rows = parseCsvRows(trimmed);
  } catch (error) {
    return { cases: [], skippedEmpty: 0, message: error instanceof Error ? error.message : 'CSV 解析失败' };
  }
  if (rows.length === 0) {
    return { cases: [], skippedEmpty: 0, message: '内容为空' };
  }

  const headerCols = rows[0];
  const looksLikeHeader = headerCols.some(c => normalizeHeader(c) !== 'ignore');

  let dataRows = rows;
  let colInput = 0;
  let colExpected = 1;
  let colTraj = -1;

  if (looksLikeHeader) {
    dataRows = rows.slice(1);
    colInput = -1;
    colExpected = -1;
    colTraj = -1;
    headerCols.forEach((h, i) => {
      const role = normalizeHeader(h);
      if (role === 'input' && colInput === -1) colInput = i;
      else if (role === 'expected' && colExpected === -1) colExpected = i;
      else if (role === 'trajectory' && colTraj === -1) colTraj = i;
    });
    if (colInput === -1 || colExpected === -1) {
      return {
        cases: [],
        skippedEmpty: 0,
        message: 'CSV 表头需包含「输入/input」与「预期输出/expected_output」对应列名',
      };
    }
  } else if (headerCols.length < 2) {
    return { cases: [], skippedEmpty: 0, message: '首行至少需要两列：输入、预期输出' };
  } else {
    dataRows = rows;
    colInput = 0;
    colExpected = 1;
    colTraj = datasetKind === 'trajectory' ? 2 : -1;
  }

  const cases: DatasetCase[] = [];
  let skippedEmpty = 0;

  for (const cols of dataRows) {
    const input = colInput >= 0 ? (cols[colInput] ?? '').trim() : '';
    const expectedOutput = colExpected >= 0 ? (cols[colExpected] ?? '').trim() : '';
    const trajectory =
      datasetKind === 'trajectory' && colTraj >= 0 ? (cols[colTraj] ?? '').trim() : '';

    if (!input && !expectedOutput) {
      skippedEmpty++;
      continue;
    }

    const base = createEmptyCase();
    cases.push({
      ...base,
      input,
      expectedOutput,
      trajectory,
      evaluationFocus: '',
      tags: [],
    });
  }

  if (cases.length === 0) {
    return { cases: [], skippedEmpty, message: '未解析到有效 CSV 行' };
  }

  return { cases, skippedEmpty };
}

/** 粘贴/文件：以 [ 或 { 开头走 JSON，否则按 CSV 解析 */
export function parseBatchAuto(text: string, datasetKind: DatasetKind): BatchImportParseResult {
  const t = text.replace(/^\uFEFF/, '').trim();
  if (!t) {
    return { cases: [], skippedEmpty: 0, message: '内容为空' };
  }
  if (t.startsWith('[') || t.startsWith('{')) {
    return parseBatchJson(text, datasetKind);
  }
  return parseBatchCsv(text, datasetKind);
}

/** 根据文件名选择解析策略（.csv / .json；其余自动识别） */
export function parseBatchFromFileContent(
  text: string,
  fileName: string,
  datasetKind: DatasetKind,
): BatchImportParseResult {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv')) return parseBatchCsv(text, datasetKind);
  if (lower.endsWith('.json')) return parseBatchJson(text, datasetKind);
  return parseBatchAuto(text, datasetKind);
}

export async function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(new Error('文件读取失败'));
    r.readAsText(file, 'UTF-8');
  });
}

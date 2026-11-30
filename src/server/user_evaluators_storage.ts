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

import {readCoreEvaluators,saveCoreEvaluators} from '@/lib/storage-core/evaluators';
import { ensureAssetVersion, withEvaluationAssetTransaction } from '@/lib/evaluation-assets/store';
import type { AssetPublication, AssetTransaction } from '@/lib/evaluation-assets/types';

/** 读取某用户的自建评估器 JSON 数组（不做结构校验） */
export async function readUserCustomEvaluators(user: string): Promise<unknown[]> {
  return readCoreEvaluators();
}

/** 覆盖写入某用户的自建评估器列表 */
export async function writeUserCustomEvaluators(user: string, items: unknown[]): Promise<void> {
  { await saveCoreEvaluators(items); return; }
}

export function evaluatorVersionContent(value: object): Record<string, unknown> {
  const card = value as Record<string, unknown>;
  const fields = ['id', 'name', 'description', 'evaluatorType', 'source', 'category', 'targetTypes', 'objectives', 'scenarios', 'runMode', 'scoreRange', 'popularity', 'mappedMetrics', 'status', 'creator', 'pointsDef', 'codeConfig', 'runtimeHref', 'runtimeNote', 'outputDescription'];
  const content = Object.fromEntries(fields.filter(key => card[key] !== undefined).map(key => [key, card[key]]));
  if (card.llmConfig && typeof card.llmConfig === 'object' && !Array.isArray(card.llmConfig)) {
    const llm = card.llmConfig as Record<string, unknown>;
    content.llmConfig = Object.fromEntries(['model', 'systemPrompt', 'userPrompt', 'skills'].filter(key => llm[key] !== undefined).map(key => [key, llm[key]]));
  }
  return content;
}

function evaluatorCards(items: unknown[]): Map<string, Record<string, unknown>> {
  return new Map(items.flatMap(item => item && typeof item === 'object' && !Array.isArray(item) && typeof (item as { id?: unknown }).id === 'string'
    ? [[(item as { id: string }).id, item as Record<string, unknown>] as const] : []));
}

export async function writeUserCustomEvaluatorsInTransaction(tx: AssetTransaction, user: string, items: unknown[], publication?: { evaluatorId: string; note?: string }): Promise<Map<string, AssetPublication>> {
  const row = await tx.customEvaluatorList.findUnique({ where: { user } });
  let old: unknown[] = [];
  if (row) {
    try { const value = JSON.parse(row.itemsJson); if (Array.isArray(value)) old = value; } catch { old = []; }
  }
  const previous = evaluatorCards(old), incoming = evaluatorCards(items);
  for (const [id, card] of previous) {
    await tx.evaluationAssetHead.updateMany({ where: { user, kind: 'evaluator', businessId: id, archived: true }, data: { archived: false } });
    await ensureAssetVersion(tx, { user, kind: 'evaluator', businessId: id, content: evaluatorVersionContent(card), source: 'legacy' });
  }
  await tx.customEvaluatorList.upsert({ where: { user }, create: { user, itemsJson: JSON.stringify(items) }, update: { itemsJson: JSON.stringify(items) } });
  const published = new Map<string, AssetPublication>();
  for (const [id, card] of incoming) {
    await tx.evaluationAssetHead.updateMany({ where: { user, kind: 'evaluator', businessId: id, archived: true }, data: { archived: false } });
    published.set(id, await ensureAssetVersion(tx, { user, kind: 'evaluator', businessId: id, content: evaluatorVersionContent(card), source: publication?.evaluatorId === id ? 'publication' : 'legacy', note: publication?.evaluatorId === id ? publication.note : undefined }));
  }
  for (const id of previous.keys()) if (!incoming.has(id)) await tx.evaluationAssetHead.updateMany({ where: { user, kind: 'evaluator', businessId: id }, data: { archived: true } });
  return published;
}

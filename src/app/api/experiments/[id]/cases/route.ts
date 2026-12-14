import {isStorageCoreEnabled} from '@/lib/storage-core/mode';
import {coreExperimentWriteRoute,appendCoreExperimentCasesRoute} from '@/lib/storage-core/experiment-routes';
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

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/storage/prisma';
import { resolveUser } from '@/lib/auth/auth';
import { recordUsageEvent } from '@/lib/usage-analytics/collector';
import { addEvalExperimentCase, evaluateEvalExperimentCase } from '@/lib/engine/experiment/run-experiment';
import { assertExperimentActive } from '@/lib/engine/experiment/cancellation-context';
import { EvaluationAssetError } from '@/lib/evaluation-assets/types';
import { requireExperimentVersionActor } from '@/lib/evaluation-assets/experiment-versions';
import { appendVersionedCases, frozenAppendDataset, type CaseInput } from '@/lib/evaluation-assets/append-experiment-cases';
export const dynamic = 'force-dynamic';

/** 单次追加上限：与向导跨页全选的 SELECT_ALL_CAP 同量级，避免一次灌爆评测队列。 */
const MAX_CASES_PER_CALL = 200;

function parse(value: string | null): Record<string, unknown> {
  try { const parsed = JSON.parse(value || '{}'); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
):Promise<Response> {
  {const {id}=await params;return coreExperimentWriteRoute(req,()=>appendCoreExperimentCasesRoute(id));}
}

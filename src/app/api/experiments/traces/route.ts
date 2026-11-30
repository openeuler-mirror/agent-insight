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

// 实验向导 ② 步：按 Agent 分页列 root trace，供圈选 case。
// ok = 简单判定（toolCallErrorCount===0 且 failures 为空/null），仅作列表状态展示。
// 对比向导：加 model 过滤参数；返回 model/skillName/skillVersion 供矩阵分组用。
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/storage/prisma';
import { resolveUser } from '@/lib/auth/auth';
import { ensureTraceTagTables } from '@/lib/trace-tags';
import { buildExecutionOwnershipWhere } from '@/lib/agent-ownership';
import { ExperimentTraceAgentError, resolveExperimentTraceAgent } from '@/lib/engine/experiment/execution-targets';
import {
  buildExperimentTraceWhere,
  parseExperimentTraceFilters,
} from '@/lib/engine/experiment/trace-filters';

export const dynamic = 'force-dynamic';

interface ExperimentTraceRow {
  id: string;
  taskId: string | null;
  query: string | null;
  finalResult: string | null;
  latency: number | null;
  tokens: number | null;
  timestamp: Date;
  toolCallErrorCount: number | null;
  failures: string | null;
  model: string | null;
  skill: string | null;
  skillVersion: number | null;
}

function isOk(row: { toolCallErrorCount: number | null; failures: string | null }): boolean {
  if ((row.toolCallErrorCount ?? 0) > 0) return false;
  const f = (row.failures || '').trim();
  if (!f || f === 'null' || f === '[]') return true;
  try {
    const parsed = JSON.parse(f);
    return Array.isArray(parsed) ? parsed.length === 0 : !parsed;
  } catch {
    return false;
  }
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const { username } = await resolveUser(req, url.searchParams.get('user'));
    if (!username) {
      return NextResponse.json({ error: 'user is required' }, { status: 401 });
    }
    const agent = (url.searchParams.get('agent') || '').trim();
    const model = (url.searchParams.get('model') || '').trim();
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(url.searchParams.get('pageSize') || '20', 10) || 20));
    const filters = parseExperimentTraceFilters(url.searchParams);
    const traceAgent = await resolveExperimentTraceAgent(username, agent);
    if (filters.tagIds.length > 0) await ensureTraceTagTables();
    const userOwnershipWhere = await buildExecutionOwnershipWhere('user');
    const where = {
      ...(traceAgent.framework ? { framework: traceAgent.framework } : {}),
      AND: [
        buildExperimentTraceWhere(username, traceAgent.agentName, filters),
        userOwnershipWhere,
      ],
    };
    // 对比向导：加 model 过滤（LLM 维度按模型查候选 trace）
    const finalWhere = model ? { ...where, model } : where;

    const [total, rows] = await Promise.all([
      prisma.execution.count({ where: finalWhere }),
      prisma.execution.findMany({
        where: finalWhere,
        orderBy: { timestamp: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true, taskId: true, query: true, finalResult: true,
          latency: true, tokens: true, timestamp: true,
          toolCallErrorCount: true, failures: true,
          model: true, skill: true, skillVersion: true,
        },
      }),
    ]);

    return NextResponse.json({
      total,
      page,
      pageSize,
      items: rows.map((r: ExperimentTraceRow) => ({
        id: r.id,
        taskId: r.taskId,
        query: r.query,
        // ③ 步"实际输出"预填来源，勾选时随行带走，免二次请求。
        finalResult: r.finalResult,
        latency: r.latency,
        tokens: r.tokens,
        timestamp: r.timestamp,
        ok: isOk(r),
        // 对比向导：返回 model/skillName/skillVersion 供矩阵分组
        model: r.model,
        skillName: r.skill,
        skillVersion: r.skillVersion,
      })),
    });
  } catch (error) {
    if (error instanceof ExperimentTraceAgentError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    console.error('[Experiment Traces Error]', error);
    return NextResponse.json({ error: 'Failed to load traces' }, { status: 500 });
  }
}

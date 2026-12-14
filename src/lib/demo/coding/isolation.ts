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

import { prisma } from '@/lib/storage/prisma';

export async function listDemoTaskIds(user: string | null): Promise<string[]> {
  const rows = await prisma.demoRun.findMany({
    where: {
      ...(user ? { user } : {}),
      taskId: { not: null },
    },
    select: { taskId: true },
    distinct: ['taskId'],
    take: 2000,
  });
  return rows.map((row: any) => row.taskId).filter((value: any): value is string => Boolean(value));
}

/**
 * 统计类查询的「排除示例数据」条件。taskId 为空的执行也必须保留，不能用 NOT IN 直接排掉。
 */
export async function demoTraceFilter(user: string | null, includeDemo: boolean): Promise<any> {
  if (includeDemo) return {};
  const taskIds = await listDemoTaskIds(user);
  if (!taskIds.length) return {};
  return { OR: [{ taskId: null }, { taskId: { notIn: taskIds } }] };
}

export async function isDemoTaskId(user: string, taskId: string | null | undefined): Promise<boolean> {
  if (!taskId) return false;
  const row = await prisma.demoRun.findFirst({ where: { user, taskId }, select: { id: true } });
  return Boolean(row);
}

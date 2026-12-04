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
import { requireCoreControlContext, withCoreControlRequest, withVerifiedCoreControlActor } from '@/lib/storage-core/control-context';
import { withCoreControlDevice } from '@/lib/storage-core/control-auth';
import { configuredCoreBackgroundActors } from '@/lib/storage-core/compat';
import { ReliabilityError } from '@/lib/reliability/client-registry';
import { reliabilityErrorResponse } from '@/lib/reliability/api-error';
import { toDemoError } from './service';

export async function demoUser(_req: Request, explicitUser?: string | null): Promise<string> {
  const { actor: { username } } = requireCoreControlContext();
  if (explicitUser?.trim() && explicitUser.trim() !== username) throw new ReliabilityError('UNAUTHORIZED', '需要登录用户', 401);
  return username;
}

export async function withDemoDeviceOwner<T>(request: Request, action: (user: string, clientId: string) => Promise<T>): Promise<T> {
  return withCoreControlDevice(request, async () => {
    const { actor, device, options } = requireCoreControlContext();
    const { actors } = await configuredCoreBackgroundActors(options);
    const owner = actors.find(candidate => candidate.principal === actor.principal
      && candidate.workspace === actor.workspace && candidate.username === actor.username);
    if (!owner || !device) throw new ReliabilityError('DEMO_OWNER_UNAVAILABLE', '示例客户端所属账号不可用', 403);
    return withVerifiedCoreControlActor(owner, () => action(actor.username, device.clientId), options);
  });
}

export async function demoResponse<T>(request: Request, scope: string, handler: () => Promise<T>, deviceRoute = false): Promise<NextResponse> {
  try {
    return NextResponse.json(await (deviceRoute && /^Bearer\s+dc_/i.test(request.headers.get('authorization') || '')
      ? handler() : withCoreControlRequest(request, handler)));
  } catch (error) {
    return reliabilityErrorResponse(toDemoError(error), scope);
  }
}

export async function demoFileResponse(
  request: Request,
  scope: string,
  handler: () => Promise<{ body: Uint8Array; contentType: string; filename: string }>,
): Promise<NextResponse> {
  try {
    const file = await withCoreControlRequest(request, handler);
    const body = new Uint8Array(file.body.byteLength);
    body.set(file.body);
    return new NextResponse(body.buffer, {
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': `attachment; filename="${file.filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return reliabilityErrorResponse(toDemoError(error), scope);
  }
}

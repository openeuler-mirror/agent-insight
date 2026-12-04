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
import { resolveUser } from '@/lib/auth/auth';
import { ReliabilityError } from '@/lib/reliability/client-registry';
import { reliabilityErrorResponse } from '@/lib/reliability/api-error';
import { getCoreExperimentContext, withCoreExperiments } from '@/lib/storage-core/experiments';
import { withCoreControlDevice } from '@/lib/storage-core/control-auth';
import { getCoreControlContext } from '@/lib/storage-core/control-context';
import { toDemoError } from './service';

export async function demoUser(req: Request, explicitUser?: string | null): Promise<string> {
  const username = getCoreExperimentContext()?.actor.username ?? getCoreControlContext()?.actor.username ?? (await resolveUser(req, explicitUser)).username;
  const requestedUser = typeof explicitUser === 'string' ? explicitUser.trim() : null;
  if (!username || (requestedUser && requestedUser !== username)) throw new ReliabilityError('UNAUTHORIZED', '需要登录用户', 401);
  return username;
}

function withDemoRequest<T>(request: Request, handler: () => Promise<T>): Promise<T> {
  return /^Bearer\s+dc_/i.test(request.headers.get('authorization') || '')
    ? withCoreControlDevice(request, handler)
    : withCoreExperiments(request, handler);
}

export async function demoResponse<T>(request: Request, scope: string, handler: () => Promise<T>): Promise<NextResponse> {
  try {
    return NextResponse.json(await withDemoRequest(request, handler));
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
    const file = await withDemoRequest(request, handler);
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

export async function demoDiagnosisResponse<T>(request: Request, scope: string, handler: () => Promise<T>): Promise<NextResponse> {
  return demoResponse(request, scope, handler);
}

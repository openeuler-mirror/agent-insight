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
import { toDemoError } from './service';

export async function demoUser(req: Request, explicitUser?: string | null): Promise<string> {
  const { username } = await resolveUser(req, explicitUser);
  if (!username) throw new ReliabilityError('UNAUTHORIZED', '需要登录用户', 401);
  return username;
}

export async function demoResponse<T>(scope: string, handler: () => Promise<T>): Promise<NextResponse> {
  try {
    return NextResponse.json(await handler());
  } catch (error) {
    return reliabilityErrorResponse(toDemoError(error), scope);
  }
}

export async function demoFileResponse(
  scope: string,
  handler: () => Promise<{ body: Uint8Array; contentType: string; filename: string }>,
): Promise<NextResponse> {
  try {
    const file = await handler();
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

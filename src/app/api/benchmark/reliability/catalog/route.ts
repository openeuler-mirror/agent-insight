// Copyright (c) 2026 Huawei Technologies Co., Ltd.
// SPDX-License-Identifier: Apache-2.0
import { NextResponse } from 'next/server'

import { resolveUser } from '@/lib/auth/auth'
import { benchmarkErrorResponse } from '@/lib/benchmark/api-error'
import { loadReliabilityCatalog } from '@/lib/benchmark/reliability-catalog'
import { BenchmarkProtocolError } from '../../../../../../packages/benchmark-protocol/src/errors'

export const dynamic = 'force-dynamic'

/** Harbor 可靠性评测的扰动目录：大类、各类默认小类、默认参数与置信度要求。 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url)
    const { username } = await resolveUser(req, url.searchParams.get('user'))
    if (!username) throw new BenchmarkProtocolError('USER_REQUIRED', '缺少用户身份', 401)
    return NextResponse.json(await loadReliabilityCatalog())
  } catch (error) {
    return benchmarkErrorResponse(error, 'benchmark/reliability/catalog')
  }
}

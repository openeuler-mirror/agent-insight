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
import { readWebAccount, writeWebPassword } from '@/lib/storage-core/web-accounts';
import { resolveUser } from '@/lib/auth/auth';
import { isAdminUser } from '@/lib/auth/admin';
import { resolveLoginMode } from '@/lib/auth/login-mode';
import { hashCorePassword, validatePasswordPolicy, verifyPassword } from '@/lib/auth/password';
import { passwordVersionOf, verifyPasswordSetupToken } from '@/lib/auth/password-setup-token';

export async function POST(request: Request) {
    if (resolveLoginMode() !== 'standalone') {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const body: any = await request.json().catch(() => ({}));
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!newPassword) {
        return NextResponse.json({ error: 'New password is required' }, { status: 400 });
    }

    // 登录返回的改密凭据只允许调用本接口；它不能拿去访问业务或管理接口。
    const setupToken = request.headers.get('x-witty-password-token')?.trim() || '';
    const setup = setupToken ? verifyPasswordSetupToken(setupToken) : null;
    const { username } = setup
        ? { username: setup.username }
        : await resolveUser(request);

    if (!username) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    const user = await readWebAccount(username);
    if (!user || user.disabledAt) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    // 凭据绑定签发时的密码版本；管理员重置或用户改密后，重置前签发的旧凭据立即作废。
    if (setup && passwordVersionOf(user) !== setup.passwordVersion) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
    }

    if (user.passwordHash) {
        if (setup) {
            // 改密 token 来自刚完成的密码登录，不再要求重复输入临时密码。
            if (!user.mustChangePassword) {
                return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
            }
        } else {
            if (!currentPassword) {
                return NextResponse.json({ error: 'Current password is required' }, { status: 400 });
            }
            if (!await verifyPassword(currentPassword, user.passwordHash)) {
                return NextResponse.json({ error: 'Current password is incorrect' }, { status: 400 });
            }
        }
    }

    const policyError = validatePasswordPolicy(newPassword, username);
    if (policyError) {
        return NextResponse.json({ error: policyError }, { status: 400 });
    }

    try {
        await writeWebPassword('password-setup', user, await hashCorePassword(newPassword), false, undefined, !!setup);
    } catch (error) {
        if ((error as {status?: number}).status === 409) {
            return NextResponse.json({error: 'Password changed, please sign in again'}, {status: 409});
        }
        throw error;
    }

    // 只有改密凭据路径需要把正式 API Key 交给浏览器；既有 Key 路径本来就有 Key。
    return NextResponse.json(
        setup
            ? { ok: true, apiKey: user.apiKey, isAdmin: isAdminUser(user.username) }
            : { ok: true },
        { headers: { 'Cache-Control': 'no-store' } },
    );
}

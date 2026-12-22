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

'use client';

import { useState } from 'react';

const logoBase = 'https://cdn.jsdelivr.net/npm/@lobehub/icons-static-svg@latest/icons';

export function ModelProviderLogo({ slug, initials, size, radius }: {
    slug?: string;
    initials: string;
    size: number;
    radius: number;
}) {
    const [variant, setVariant] = useState<'color' | 'plain' | 'failed'>('color');
    const showLogo = !!slug && variant !== 'failed';
    return <div aria-hidden className="grid shrink-0 place-items-center border border-card-border font-semibold tracking-[0.02em]"
        style={{
            width: size, height: size, borderRadius: radius, fontSize: Math.round(size * 0.32),
            background: showLogo ? '#fff' : 'var(--background-secondary)',
            padding: showLogo ? Math.round(size * 0.16) : 0,
            color: 'var(--foreground)',
        }}>
        {showLogo ? <img
            src={`${logoBase}/${slug}${variant === 'color' ? '-color' : ''}.svg`}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setVariant(variant === 'color' ? 'plain' : 'failed')}
            className="size-full object-contain"
        /> : initials}
    </div>;
}

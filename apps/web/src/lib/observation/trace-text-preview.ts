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

/** 详情面板内联预览的字符上限；超过部分通过「查看全部」读取。 */
export const TRACE_INLINE_PREVIEW_CHARS = 20_000;

/** 折叠块（DisclosureBar）展开后内联渲染的字符上限。 */
export const TRACE_DISCLOSURE_PREVIEW_CHARS = 8_000;

export interface TextPreview {
    text: string;
    truncated: boolean;
    totalChars: number;
}

export function truncateForPreview(text: string, maxChars: number): TextPreview {
    const totalChars = text.length;
    if (maxChars <= 0 || totalChars <= maxChars) {
        return { text, truncated: false, totalChars };
    }
    // 不要从代理对中间切开，否则预览尾部会出现半个字符。
    let end = maxChars;
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    return { text: text.slice(0, end), truncated: true, totalChars };
}

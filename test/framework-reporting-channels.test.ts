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

import test from 'node:test';
import assert from 'node:assert/strict';
import { getSelectedReportingChannels } from '@/lib/ingest/framework-reporting-channels';

test('OpenCode 只展示 JSON 会话快照入口', () => {
    assert.deepEqual(getSelectedReportingChannels(['opencode']), [
        {
            id: 'json-snapshot',
            endpoint: '/api/ingest/upload',
            labelZh: 'JSON 会话快照',
            labelEn: 'JSON session snapshot',
            frameworks: ['opencode'],
        },
    ]);
});

test('each Python setup uses its own reporting endpoint', () => {
    assert.deepEqual(getSelectedReportingChannels(['langchain']).map(channel => channel.endpoint), ['/api/public/otel/v1/traces']);
    assert.deepEqual(getSelectedReportingChannels(['llamaindex']).map(channel => channel.endpoint), ['/api/ingest/otel/v1/traces']);
});

test('多选框架按通道去重并保留每个通道对应的框架', () => {
    const channels = getSelectedReportingChannels(['claude', 'openclaw', 'trae']);

    assert.deepEqual(channels.map(channel => ({
        id: channel.id,
        endpoint: channel.endpoint,
        frameworks: channel.frameworks,
    })), [
        {
            id: 'otlp-logs',
            endpoint: '/api/ingest/otel/v1/logs',
            frameworks: ['claude', 'openclaw'],
        },
        {
            id: 'otlp-traces',
            endpoint: '/api/ingest/otel/v1/traces',
            frameworks: ['openclaw'],
        },
        {
            id: 'json-snapshot',
            endpoint: '/api/ingest/upload',
            frameworks: ['trae'],
        },
    ]);
});

test('重复、空白和未知框架不会产生重复或虚假的通道', () => {
    assert.deepEqual(getSelectedReportingChannels([' QWENCODE ', 'qwencode']), [
        {
            id: 'otlp-logs',
            endpoint: '/api/ingest/otel/v1/logs',
            labelZh: 'OTLP Logs',
            labelEn: 'OTLP Logs',
            frameworks: ['qwencode'],
        },
        {
            id: 'otlp-traces',
            endpoint: '/api/ingest/otel/v1/traces',
            labelZh: 'OTLP Traces',
            labelEn: 'OTLP Traces',
            frameworks: ['qwencode'],
        },
    ]);
    assert.deepEqual(getSelectedReportingChannels(['', 'unknown']), []);
});

test('Goal Plus 展示 worker Trace 与跨 Session 关系通道', () => {
    assert.deepEqual(getSelectedReportingChannels(['goal-plus']).map(channel => ({
        id: channel.id,
        endpoint: channel.endpoint,
    })), [
        { id: 'otlp-traces', endpoint: '/api/ingest/otel/v1/traces' },
        { id: 'collaboration-sessions', endpoint: '/api/ingest/collaborations/sessions' },
        { id: 'collaboration-events', endpoint: '/api/ingest/collaborations/events' },
    ]);
});

test('Pi Agent 展示主 Trace 与主 Session 绑定通道', () => {
    assert.deepEqual(getSelectedReportingChannels(['pi-agent']).map(channel => ({
        id: channel.id,
        endpoint: channel.endpoint,
    })), [
        { id: 'otlp-traces', endpoint: '/api/ingest/otel/v1/traces' },
        { id: 'collaboration-sessions', endpoint: '/api/ingest/collaborations/sessions' },
    ]);
});

test('MCTS xGovernor 展示 Trace 与 Runtime 关系通道', () => {
    assert.deepEqual(getSelectedReportingChannels(['mcts-xgovernor']).map(channel => channel.id), [
        'otlp-traces',
        'collaboration-sessions',
        'collaboration-events',
    ]);
});

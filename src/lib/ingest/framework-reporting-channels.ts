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

export type ReportingChannelId =
    | 'otlp-logs'
    | 'otlp-traces'
    | 'langfuse-traces'
    | 'json-snapshot'
    | 'goal-plus-snapshots'
    | 'collaboration-sessions'
    | 'collaboration-events';

export type ReportingChannel = {
    id: ReportingChannelId;
    endpoint: string;
    labelZh: string;
    labelEn: string;
};

export type SelectedReportingChannel = ReportingChannel & {
    frameworks: string[];
};

export const REPORTING_CHANNELS: readonly ReportingChannel[] = [
    {
        id: 'otlp-logs',
        endpoint: '/api/ingest/otel/v1/logs',
        labelZh: 'OTLP Logs',
        labelEn: 'OTLP Logs',
    },
    {
        id: 'otlp-traces',
        endpoint: '/api/ingest/otel/v1/traces',
        labelZh: 'OTLP Traces',
        labelEn: 'OTLP Traces',
    },
    {
        id: 'langfuse-traces',
        endpoint: '/api/public/otel/v1/traces',
        labelZh: 'Langfuse 兼容入口',
        labelEn: 'Langfuse-compatible endpoint',
    },
    {
        id: 'json-snapshot',
        endpoint: '/api/ingest/upload',
        labelZh: 'JSON 会话快照',
        labelEn: 'JSON session snapshot',
    },
    {
        id: 'goal-plus-snapshots',
        endpoint: '/api/ingest/goal-plus/v1/snapshots',
        labelZh: 'Goal Plus 语义快照',
        labelEn: 'Goal Plus semantic snapshots',
    },
    {
        id: 'collaboration-sessions',
        endpoint: '/api/ingest/collaborations/sessions',
        labelZh: '跨 Session 绑定',
        labelEn: 'Cross-session bindings',
    },
    {
        id: 'collaboration-events',
        endpoint: '/api/ingest/collaborations/events',
        labelZh: '跨 Session 关系事件',
        labelEn: 'Cross-session relation events',
    },
];

const FRAMEWORK_REPORTING_CHANNELS: Readonly<Record<string, readonly ReportingChannelId[]>> = {
    opencode: ['json-snapshot'],
    claude: ['otlp-logs'],
    codeagent: ['otlp-logs'],
    openclaw: ['otlp-logs', 'otlp-traces'],
    hermes: ['otlp-traces'],
    xiaoo: ['otlp-traces'],
    jiuwen: ['otlp-traces'],
    llamaindex: ['otlp-traces'],
    langchain: ['langfuse-traces'],
    qoder: ['otlp-traces'],
    trae: ['json-snapshot'],
    actrail: ['otlp-traces'],
    'pi-agent': ['otlp-traces', 'collaboration-sessions'],
    'goal-plus': ['otlp-traces', 'collaboration-sessions', 'collaboration-events'],
    'mcts-xgovernor': ['otlp-traces', 'collaboration-sessions', 'collaboration-events'],
    qwencode: ['otlp-logs', 'otlp-traces'],
    codex: ['otlp-traces'],
    'deepseek-harness': ['otlp-logs'],
    workbuddy: ['otlp-traces'],
};

export function getSelectedReportingChannels(
    frameworks: readonly string[],
): SelectedReportingChannel[] {
    const selectedFrameworks = Array.from(new Set(
        frameworks.map(framework => framework.trim().toLowerCase()).filter(Boolean),
    ));

    return REPORTING_CHANNELS.flatMap(channel => {
        const matchedFrameworks = selectedFrameworks.filter(framework =>
            FRAMEWORK_REPORTING_CHANNELS[framework]?.includes(channel.id),
        );
        return matchedFrameworks.length ? [{ ...channel, frameworks: matchedFrameworks }] : [];
    });
}

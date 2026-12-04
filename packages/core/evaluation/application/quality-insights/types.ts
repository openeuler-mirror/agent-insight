import type { QualityErrorNode } from '../../interfaces/quality-insight-service';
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

// 质量监控（Quality Monitoring）领域引擎 — 内存数据契约（非持久化）。
// 字段形状对齐 design/evaluation/quality-monitoring/quality-monitoring-design.md §5.2。
// 引擎为纯聚合函数：collect → problem → score(错误维消费问题汇总) → trend。



export type Priority = 'P0' | 'P1' | 'P2';

export type QualityStatus = '达标' | '关注' | '异常';

export interface TraceLite {
    executionId: string;
    taskId?: string;
    ts: string | Date;
    agentName?: string;
    framework?: string;
    model?: string;
    query?: string;

    toolCallErrorCount?: number;
    failures?: { failure_type?: string; description?: string; context?: string; node?: QualityErrorNode; object?: string }[];          // 解析自 Execution.failures(JSON)

    // 过程维（确定性 + join 轨迹）
    toolCallCount?: number;
    llmCallCount?: number;
    stepCount?: number;
    trajectory?: TrajectoryLite | null; // join TrajectoryEvalResult
    skillTriggerRate?: number | null;
    invokedSkills?: { name: string; version: number | null }[];

    // 成本维（原始量，必有）
    tokens?: number;
    cost?: number;
    latency?: number;

    // 问题来源

    // 安全（命中即 0）
    safety?: 0 | 1;
}

export interface TrajectoryLite {
    score: number;                      // 0–1
    dims: {
        completeness?: number | null;   // 0–1
        toolChoice: number;             // 0–1
        redundancy: number;             // 0–1
        attribution?: number | null;    // 0–1（仅展示，不计权）
    };
}

export interface DimScore {
    score: number;            // 0–100
    status: QualityStatus;
    coverage: number;         // ∈[0,1] 有效样本 / 总样本
    n: number;                // 有效样本量
    signal?: string;          // 一句诊断
    /** 该维下细分指标（用于过程维子条 / 卡片明细）。 */
    metrics?: MetricScore[];
}

export interface MetricScore {
    key: string;
    label: string;
    priority: Priority;
    score: number | null;     // null = N/A（不计入分母，BR-005）
    coverage: number;
    n: number;
    /** 条件触发型指标（如 Skill 遵从）标注口径，例 "条件触发 · 32/265"。 */
    note?: string;
    confidence?: number;
    methodBreakdown?: Record<string, number>;
    naReason?: string;
    evidence?: Array<{
        executionId: string;
        reason: string;
        score?: number | null;
        confidence?: number;
        detail?: Record<string, unknown>;
    }>;
}

export interface CompositeScore {
    score: number;            // 0–100
    status: QualityStatus;
    p0: number | null;
    p1: number | null;
    p2: number | null;
    /** P0 硬阈值命中 → 封顶降级标红（BR-004/010）。 */
    capped: boolean;
    cappedReason?: string;
}

export interface TrendBucket {
    bucket_ts: string;
    n_traces: number;
    ratios: Record<string, number | null>;                            // 0–100；null = 该桶无有效观测数据
    percentiles: Record<string, { p50: number; p90: number; p95: number }>;
    composite: number;
    errorCount: number;
    anomaly?: boolean;
    /** 样本不足 → 置灰标置信度不足（BR-007）。 */
    lowConfidence?: boolean;
}

export type TrendGranularity = 'hour' | 'day' | 'week';

export type WindowKind = '1d' | '1w' | '1m' | 'custom';

export interface ScoringPolicy {
    weights: { P0: number; P1: number; P2: number };
    status: { 达标: number; 关注: number };   // 绝对阈值：≥达标→达标；≥关注→关注；否则异常
    thetaSample: number;
    bucket: { min: number; max: number };
    slaRefreshMs: number;
    /** 成本归一基线（预算/SLO 上限），超过即 0 分（"是否失控烧钱"）。 */
    costBudget: { latencyMs: number; tokens: number; steps: number };
}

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

/**
 * Case 级评估上下文契约与转换函数。
 *
 * EvaluatorCaseContext 是业务代码使用的当前上下文类型，底层 V1 契约保存评估发生时显式
 * 可用的 Tool/Skill 目录；它可以来自实验 API、
 * 数据集的 available_tools / available_skills，也可以从 ExperimentCase.evaluatorContextJson
 * 读回。这里统一负责校验、规范化、序列化、存量 JSON 解析和能力名称匹配，不执行评分。
 *
 * 缺少上下文表示无法评估工具类指标；显式 availableTools=[] 则表示调用方确认没有可用
 * Tool，仍是有效上下文。availableSkills 可选，Agent 和子 Agent 不属于该能力目录。
 */
export const EVALUATOR_CASE_CONTEXT_SCHEMA_VERSION = 1 as const;

export type EvaluatorCapabilityKind = 'tool' | 'skill';

/** OpenCode/Jiuwen 的 Skill 加载入口；实际能力名称来自调用参数或 availableSkills。 */
export const SKILL_LOADER_TOOL_NAMES = new Set([
  'skill', 'load_skill', 'skill_view', 'skill_tool',
]);

export interface EvaluatorToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export type EvaluatorSkillDescriptor = EvaluatorToolDescriptor;

export interface EvaluatorCapabilityDescriptor extends EvaluatorToolDescriptor {
  kind: EvaluatorCapabilityKind;
}

export interface EvaluatorCaseContextV1 {
  schemaVersion: typeof EVALUATOR_CASE_CONTEXT_SCHEMA_VERSION;
  availableTools: EvaluatorToolDescriptor[];
  availableSkills?: EvaluatorSkillDescriptor[];
}

/** 业务代码使用当前别名；版本后缀只保留在持久化 schema 定义中。 */
export type EvaluatorCaseContext = EvaluatorCaseContextV1;

export function canonicalToolName(name: string): string {
  return name.trim().toLowerCase();
}

export function isSkillLoaderToolName(name: string): boolean {
  return SKILL_LOADER_TOOL_NAMES.has(canonicalToolName(name));
}

export function canonicalCapabilityKey(kind: EvaluatorCapabilityKind, name: string): string {
  return `${kind}:${canonicalToolName(name)}`;
}

export function listEvaluatorCapabilities(context: EvaluatorCaseContext): EvaluatorCapabilityDescriptor[] {
  return [
    ...context.availableTools.map((tool) => ({ ...tool, kind: 'tool' as const })),
    ...(context.availableSkills ?? []).map((skill) => ({ ...skill, kind: 'skill' as const })),
  ];
}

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

import type { SkillWorkflowDefinition } from '../../optimization/interfaces/skill-optimization-service';

export function generateExecutionMatchPrompt(
  expectedFlow: SkillWorkflowDefinition,
  actualSteps: string,
  skillName: string
): string {
  return `
你是一个专家，擅长分析 Agent 执行轨迹并将其与预期工作流程进行比较。

Skill "${skillName}" 的预期流程：
---
${JSON.stringify(expectedFlow, null, 2)}
---

实际执行步骤：
---
${actualSteps}
---

你的任务是：
1. 为每个输入的 evaluationStep 生成一条匹配记录（放在 matches 数组）
2. 将 evaluationStep 与预期流程匹配，或标记为意外步骤
3. 找出所有未被实际执行匹配的预期步骤（放在 skippedExpectedSteps 数组）
4. 为有问题的步骤提供简短分析

请只用 JSON 对象回复，格式如下：
{
  "matches": [
    {
      "evaluationStepId": "main-0",
      "expectedStepId": "step-1",
      "expectedStepName": "预期流程中的步骤名称",
      "matchStatus": "matched",
      "matchReason": "简要解释"
    }
  ],
  "skippedExpectedSteps": [
    {
      "expectedStepId": "step-3",
      "expectedStepName": "被跳过的预期步骤名称"
    }
  ],
  "summary": {
    "totalSteps": 5,
    "matchedSteps": 3,
    "partialSteps": 0,
    "unexpectedSteps": 1,
    "skippedSteps": 1,
    "orderViolations": 0,
    "overallScore": 0.75
  },
  "problemSteps": [
    {
      "evaluationStepId": "main-2",
      "stepName": "步骤名称",
      "status": "unexpected",
      "problem": "问题描述",
      "suggestion": "改进建议"
    }
  ]
}

匹配状态值（只用于 matches 数组）：
- "matched": 步骤与预期流程匹配良好（符合预期）
- "partial": 步骤部分匹配，意图正确但执行方式有问题（部分偏离）
- "unexpected": 步骤完全不在预期流程中（非预期调用）
- "non_business": 步骤是上下文收集、环境预热、读取 Skill/文件/日志、背景探索等过渡操作，不属于主 Skill 业务流程

重要规则：
1. matches 数组：必须包含每个输入 evaluationStep 的记录，不能遗漏
2. matches 数组中的 matchStatus 只能是 "matched"、"partial"、"unexpected" 或 "non_business"，不能是 "skipped"
3. skippedExpectedSteps 数组：包含所有未被实际执行匹配的预期步骤（即被跳过的预期步骤）
4. 必须原样返回输入里的 evaluationStepId；不要返回 actualStepIndex，不要使用数组下标代替 evaluationStepId
5. problemSteps 只包含有问题的 evaluationStep（status 为 partial 或 unexpected）；non_business 不写入 problemSteps
6. problemSteps 的 problem/suggestion 必须简短，避免重复复制同一段长分析
7. 实际执行步骤已经是主 Skill 视角的摘要；如果某一步是“委派/调用子 Skill”，只判断这次委派是否属于主 Skill 预期，不要展开分析子 Skill 内部行为
8. 输入中的 uiStepIndexes 只用于定位，不要改写步骤标题或描述
9. 过渡操作包括：背景代理探索、读取/加载 SKILL.md、grep/less/cat/sed/head/tail 查看原始上下文、读取日志或文件以收集上下文、环境初始化/工作区检查。它们不应被判为 unexpected。

评分指南：
- matched: 贡献 1.0 分
- partial: 贡献 0.5 分
- unexpected: 贡献 -0.2 分（惩罚）
- non_business: 不参与评分分子和分母
- skipped: 贡献 0 分
- orderViolations: 每个 -0.1 分惩罚
`;
}

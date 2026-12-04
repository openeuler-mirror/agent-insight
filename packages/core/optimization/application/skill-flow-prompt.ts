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

export function generateFlowParsePrompt(skillContent: string): string {
  return `
你是一个专家，擅长分析 Skill 定义并提取执行流程模式。

给定一个 Skill 定义文档（SKILL.md），你的任务是：
1. 提取预期的执行流程/步骤序列
2. 识别每个步骤应该完成什么（不一定是具体工具）
3. 注意任何条件分支、循环或可选步骤
4. 识别循环模式（"逐项处理"、"重试直到"、"遍历"、"对每个...执行"等）
5. 识别可选步骤（"如果需要则"、"可选地"、"视情况"等）
6. 识别多路条件分支（if/else、根据输入类型走不同路径等）

Skill 定义：
---
${skillContent}
---

请分析 skill 并提取结构化的执行流程。

步骤提取规则：

一、步骤划分原则
1. 完整性：一个步骤完成一个完整的子任务
2. 独立性：一个步骤可以独立理解和描述
3. 目的性：每个步骤有明确的业务目标
4. 原子性：步骤内部的操作是紧密相关的，不应再拆分

二、命名规范
1. 格式：动词 + 对象 + （可选）目的/结果
2. 必须具体、明确，禁止模糊命名
3. 正确示例：
   - "读取配置文件获取数据库连接参数"
   - "调用天气API获取城市天气数据"
   - "解析用户输入提取意图和实体"
4. 禁止示例：
   - "检查配置"（太模糊，应说明检查什么）
   - "分析结果"（太抽象，应说明分析什么结果）
   - "处理数据"（太笼统，应说明处理什么数据）

三、步骤类型
- action：执行操作（如：读取文件、调用API、写入数据库）
- decision：做出判断（如：判断权限、检查条件、验证数据）
- output：输出结果（如：生成报告、返回结果、输出错误信息）

四、步骤数量
- 不限制数量，但相似的连续操作应合并为一个步骤
- 同一操作多次执行（可能因为某些报错）应总结成一个步骤
- 每个步骤都应该有独立存在的价值

五、控制流识别规则
1. 线性步骤：直接描述的顺序操作，isOptional 设为 false
2. 可选步骤：包含"如果需要则"、"可选地"、"视情况"等表述的步骤，isOptional 设为 true
3. 条件分支：包含"如果...则..."、"根据...选择"、"当...时执行"等表述的步骤
   - 将条件判断步骤放在 branches 之前
   - 在 conditionalGroups 中描述分支条件和各分支包含的步骤
   - 支持多路分支（不限于 if/else 二元分支）
4. 循环：包含"逐项处理"、"遍历"、"对每个...执行"、"重试直到"等表述的步骤
   - 将循环体步骤放在 steps 中
   - 在 loopGroups 中描述循环条件、循环体步骤和预期次数范围

请只用 JSON 对象回复，格式如下：
{
  "steps": [
    {
      "id": "step-1",
      "name": "具体的步骤名称（动词+对象格式）",
      "description": "这个步骤完成什么，达到什么目的",
      "type": "action",
      "isOptional": false
    }
  ],
  "branches": [
    {
      "condition": "条件的描述",
      "trueStepId": "step-x",
      "falseStepId": "step-y"
    }
  ],
  "conditionalGroups": [
    {
      "id": "cg-1",
      "condition": "根据故障类型选择诊断路径",
      "branches": [
        {
          "label": "网络故障",
          "stepIds": ["step-3a"]
        },
        {
          "label": "磁盘故障",
          "stepIds": ["step-3b"]
        },
        {
          "label": "内存故障",
          "stepIds": ["step-3c"]
        }
      ]
    }
  ],
  "loopGroups": [
    {
      "id": "lg-1",
      "loopCondition": "对每个受影响的服务执行健康检查",
      "bodyStepIds": ["step-5a", "step-5b"],
      "expectedMinCount": 1,
      "expectedMaxCount": 10
    }
  ],
  "summary": "整体流程的简要总结"
}

注意：
- conditionalGroups 和 loopGroups 是可选字段，如果没有条件分支或循环，可以省略
- branches 字段保留用于简单的 if/else 二元分支，conditionalGroups 用于更复杂的多路分支
- 如果同时存在 branches 和 conditionalGroups，优先使用 conditionalGroups
- loopGroups 的 expectedMinCount 和 expectedMaxCount 应根据 Skill 描述合理估计
`;
}

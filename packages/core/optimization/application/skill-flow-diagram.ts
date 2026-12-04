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

import type { SkillWorkflowDefinition } from '../interfaces/skill-optimization-service';

function sanitizeMermaidLabel(label: string): string {
  return label
    .replace(/\\/g, '\\\\')
    .replace(/"/g, "'")
    .replace(/\(/g, '（')
    .replace(/\)/g, '）')
    .replace(/\[/g, '［')
    .replace(/\]/g, '］')
    .replace(/\{/g, '｛')
    .replace(/\}/g, '｝')
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/\|/g, '｜')
    .replace(/[\r\n]/g, ' ')
    .trim();
}

export function generateSkillFlowDiagram(flow: SkillWorkflowDefinition): string {
  const lines: string[] = ['flowchart TD'];

  flow.steps.forEach((step, index) => {
    const nodeId = `S${index + 1}`;
    const cfType = step.controlFlowType || 'required';
    const prefix = cfType === 'loop' ? '🔄 ' : '';
    const label = sanitizeMermaidLabel(`${prefix}${index + 1}. ${step.name}`);
    const nodeType = step.type === 'decision' ? '{' + label + '}' :
                     step.type === 'output' ? '((' + label + '))' :
                     '[' + label + ']';
    lines.push(`    ${nodeId}${nodeType}`);
  });

  const branchStepIds = new Set<string>();
  const branchStepsMap = new Map<string, string[]>();

  if (flow.conditionalGroups) {
    for (const cg of flow.conditionalGroups) {
      for (const branch of cg.branches) {
        if (branch.stepIds && branch.stepIds.length > 0) {
          branchStepsMap.set(branch.label, branch.stepIds);
          for (const stepId of branch.stepIds) {
            branchStepIds.add(stepId);
          }
        }
      }
    }
  }

  for (let i = 0; i < flow.steps.length - 1; i++) {
    const currentStep = flow.steps[i];
    const nextStep = flow.steps[i + 1];
    const currentNode = `S${i + 1}`;
    const nextNode = `S${i + 2}`;

    const branch = flow.branches?.find(b =>
      b.trueStepId === nextStep?.id ||
      b.falseStepId === nextStep?.id
    );

    if (branch && currentStep.type === 'decision') {
      lines.push(`    ${currentNode} -->|是| ${nextNode}`);
      const falseStepIndex = flow.steps.findIndex(s => s.id === branch.falseStepId);
      if (falseStepIndex !== -1 && falseStepIndex !== i + 1) {
        lines.push(`    ${currentNode} -->|否| S${falseStepIndex + 1}`);
      }
    } else {
      const currentIsBranch = branchStepIds.has(currentStep.id);
      const nextIsBranch = branchStepIds.has(nextStep.id);

      if (!currentIsBranch && nextIsBranch) {
        continue;
      }

      if (currentIsBranch && nextIsBranch) {
        let sameBranch = false;
        for (const [, stepIds] of branchStepsMap) {
          const currentIndex = stepIds.indexOf(currentStep.id);
          const nextIndex = stepIds.indexOf(nextStep.id);
          if (currentIndex !== -1 && nextIndex !== -1 && nextIndex === currentIndex + 1) {
            sameBranch = true;
            break;
          }
        }
        if (!sameBranch) {
          continue;
        }
      }

      lines.push(`    ${currentNode} --> ${nextNode}`);
    }
  }

  if (flow.conditionalGroups) {
    for (const cg of flow.conditionalGroups) {
      let maxStepIndex = -1;
      let minStepIndex = flow.steps.length;

      for (const branch of cg.branches) {
        if (!branch.stepIds || branch.stepIds.length === 0) continue;

        const firstStepIndex = flow.steps.findIndex(s => s.id === branch.stepIds[0]);
        if (firstStepIndex !== -1 && firstStepIndex < minStepIndex) {
          minStepIndex = firstStepIndex;
        }

        branch.stepIds.forEach(id => {
          const idx = flow.steps.findIndex(s => s.id === id);
          if (idx > maxStepIndex) {
            maxStepIndex = idx;
          }
        });
      }

      let decisionIndex = -1;
      if (minStepIndex > 0 && flow.steps[minStepIndex - 1].type === 'decision') {
          decisionIndex = minStepIndex - 1;
      } else {
          const dStep = flow.steps.find(s => s.type === 'decision');
          if (dStep) decisionIndex = flow.steps.indexOf(dStep);
      }

      if (decisionIndex !== -1) {
        for (const branch of cg.branches) {
           if (!branch.stepIds || branch.stepIds.length === 0) continue;
           const firstStepIndex = flow.steps.findIndex(s => s.id === branch.stepIds[0]);
           if (firstStepIndex !== -1) {
               lines.push(`    S${decisionIndex + 1} -->|${sanitizeMermaidLabel(branch.label)}| S${firstStepIndex + 1}`);
           }
        }
      }

      const commonStepIndex = maxStepIndex + 1;
      if (commonStepIndex > 0 && commonStepIndex < flow.steps.length) {
        const commonNode = `S${commonStepIndex + 1}`;
        for (const branch of cg.branches) {
          if (!branch.stepIds || branch.stepIds.length === 0) continue;

          const lastStepId = branch.stepIds[branch.stepIds.length - 1];
          const lastStepIndex = flow.steps.findIndex(s => s.id === lastStepId);

          if (lastStepIndex !== -1 && lastStepIndex !== commonStepIndex - 1) {
            lines.push(`    S${lastStepIndex + 1} --> ${commonNode}`);
          }
        }
      }
    }
  }

  lines.push('');
  lines.push('    style S1 fill:#38bdf8,color:#0f172a');

  const lastStep = `S${flow.steps.length}`;
  if (flow.steps[flow.steps.length - 1]?.type === 'output') {
    lines.push(`    style ${lastStep} fill:#4ade80,color:#0f172a`);
  }

  flow.steps.forEach((step, index) => {
    const nodeId = `S${index + 1}`;
    const cfType = step.controlFlowType || 'required';
    if (cfType === 'optional') {
      lines.push(`    style ${nodeId} stroke-dasharray: 5 5`);
    } else if (cfType === 'loop') {
      lines.push(`    style ${nodeId} fill:#a78bfa,color:#0f172a`);
    } else if (cfType === 'conditional') {
      lines.push(`    style ${nodeId} fill:#fbbf24,color:#0f172a`);
    } else if (cfType === 'handoff') {
      lines.push(`    style ${nodeId} fill:#4ade80,color:#0f172a`);
    }
  });

  return lines.join('\n');
}

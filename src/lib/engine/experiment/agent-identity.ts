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

export const JIUWEN_AGENT_NAME = 'jiuwenswarm';
export const JIUWEN_DEFAULT_AGENT_NAME = 'main_agent';

export function canonicalExperimentAgentName(platform: string, agent: string): string {
  const normalizedPlatform = platform.trim().toLowerCase();
  const normalizedAgent = agent.trim();
  if (normalizedPlatform === JIUWEN_AGENT_NAME && normalizedAgent === JIUWEN_DEFAULT_AGENT_NAME) {
    return JIUWEN_AGENT_NAME;
  }
  if (normalizedPlatform === 'xiaoo' && normalizedAgent.toLowerCase() === 'defaultagent') {
    return 'xiaoo';
  }
  if (['pi-mcts', 'xiao-mcts'].includes(normalizedPlatform) && normalizedAgent.toLowerCase() === normalizedPlatform) {
    return 'mcts-coordinator';
  }
  return normalizedAgent;
}

export function experimentTraceAgentWhere(agentName: string) {
  return agentName === JIUWEN_AGENT_NAME
    ? { OR: [{ agentName }, { agentName: JIUWEN_DEFAULT_AGENT_NAME, framework: JIUWEN_AGENT_NAME, isSubagent: false }] }
    : { agentName };
}

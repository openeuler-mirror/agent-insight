import { dirname } from 'node:path';
import type { HarborPreparationInput, HarborPreparationResult } from '../../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { isEnterpriseEvaluationAgent } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import {
  checkHarborEnterpriseSelection, checkHarborOpenCodeSelection, checkHarborXiaoOSelection, resolveHarborJiuwenModel,
} from './device-platforms';
import { probeCommand } from './environment-probe';
import { verifyHarborAgentAssets } from './harbor-assets';
import { prepareHarborEnterprise } from './harbor-enterprise';
import type { PrepareHarborRuntime } from './harbor-runtime';

export function createHarborPreparation({ script, prepare, openCode, openCodeModel }: {
  script: string; prepare: PrepareHarborRuntime; openCode?: string; openCodeModel?: string;
}) {
  return async (input: HarborPreparationInput, signal: AbortSignal): Promise<HarborPreparationResult> => {
    try {
      signal.throwIfAborted();
      const { platform, agent, model } = input;
      let kind: string;
      let adapter: string;
      let validate: () => Promise<unknown>;
      if (platform === 'opencode') {
        kind = 'opencode';
        adapter = agent === kind ? 'opencode_v2:OpenCodeV2' : 'opencode_v2:OpenCodeMounted';
        validate = () => checkHarborOpenCodeSelection(openCode, openCodeModel, agent, model, signal);
      } else if (platform === 'xiaoo' && agent === 'xiaoo') {
        kind = agent;
        adapter = 'xiaoo_agent:XiaoO';
        validate = () => checkHarborXiaoOSelection(script, model, signal);
      } else if (platform === 'openjiuwen' && agent === 'jiuwenswarm') {
        kind = agent;
        adapter = 'jiuwen_agent:JiuwenSwarm';
        validate = () => resolveHarborJiuwenModel(model, signal, { verifyCatalog: true });
      } else if (platform === 'openjiuwen' && isEnterpriseEvaluationAgent(agent)) {
        kind = 'jiuwenswarm-enterprise';
        adapter = 'jiuwen_enterprise_agent:JiuwenEnterprise';
        validate = () => checkHarborEnterpriseSelection(script, agent, model, signal);
      } else {
        return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_AGENT_OR_MODEL_UNAVAILABLE' };
      }

      const runtime = await prepare(signal, async () => {
        await validate();
        await verifyHarborAgentAssets(script, kind);
      });
      if (kind === 'jiuwenswarm-enterprise') await prepareHarborEnterprise(runtime.python, script, agent, signal);
      const checked = await probeCommand(runtime.python, [script, 'check-agent', kind, '--', model], { signal, timeout: 20_000,
        ...(kind === 'jiuwenswarm-enterprise' && agent !== kind && { env: { ...process.env, INSIGHT_HARBOR_ENTERPRISE_AGENT: agent } }) });
      if (!checked) return { kind: 'harbor-prepare', issue: kind === 'jiuwenswarm'
        ? 'DEVICE_HARBOR_JIUWEN_RUNTIME_UNAVAILABLE' : 'DEVICE_HARBOR_AGENT_CONFIGURATION_UNAVAILABLE' };
      const schema = await probeCommand(runtime.binary, ['agent', 'schema', adapter, '--json'], {
        signal, timeout: 10_000, env: { ...process.env, PYTHONPATH: dirname(script), LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
      });
      return { kind: 'harbor-prepare', ...(!schema && { issue: 'DEVICE_HARBOR_ADAPTER_UNAVAILABLE' }) };
    } catch (error) {
      signal.throwIfAborted();
      const code = error instanceof Error ? error.message : '';
      return { kind: 'harbor-prepare', issue: code === 'DEVICE_OPENCODE_AGENT_UNAVAILABLE' ? 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE'
        : /^DEVICE_HARBOR_[A-Z0-9_]+$/.test(code) ? code : 'DEVICE_HARBOR_PREPARATION_FAILED' };
    }
  };
}

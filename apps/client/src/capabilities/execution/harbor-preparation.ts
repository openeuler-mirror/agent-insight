import { harborHarness } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import { dirname } from 'node:path';
import { harborReliabilityProtocol, type HarborPreparationInput, type HarborPreparationResult } from '../../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { isEnterpriseEvaluationAgent } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import {
  checkHarborEnterpriseSelection, checkHarborOpenCodeSelection, checkHarborXiaoOSelection, resolveHarborJiuwenModel,
} from './device-platforms';
import { probeCommand } from './environment-probe';
import { verifyHarborAgentAssets } from './harbor-assets';
import { prepareHarborEnterprise } from './harbor-enterprise';
import type { PrepareHarborRuntime } from './harbor-runtime';

export interface HarborPreparationDependencies {
  script: string;
  prepare: PrepareHarborRuntime;
  openCode?: string;
  openCodeModel?: string;
  checkOpenCode?: typeof checkHarborOpenCodeSelection;
  checkXiaoO?: typeof checkHarborXiaoOSelection;
  resolveJiuwen?: typeof resolveHarborJiuwenModel;
  checkEnterprise?: typeof checkHarborEnterpriseSelection;
  verifyAssets?: typeof verifyHarborAgentAssets;
  prepareEnterprise?: typeof prepareHarborEnterprise;
  probe?: typeof probeCommand;
}

/** Create the Harbor environment precheck handler for `harbor-prepare` commands. */
export function createHarborPreparation({
  script, prepare, openCode, openCodeModel,
  checkOpenCode = checkHarborOpenCodeSelection,
  checkXiaoO = checkHarborXiaoOSelection,
  resolveJiuwen = resolveHarborJiuwenModel,
  checkEnterprise = checkHarborEnterpriseSelection,
  verifyAssets = verifyHarborAgentAssets,
  prepareEnterprise = prepareHarborEnterprise,
  probe = probeCommand,
}: HarborPreparationDependencies) {
  return async (input: HarborPreparationInput, signal: AbortSignal): Promise<HarborPreparationResult> => {
    try {
      signal.throwIfAborted();
      const { platform, agent, model, reliability } = input;
      let kind: string;
      let adapter: string;
      let validate: () => Promise<unknown>;
      if (platform === 'opencode') {
        if (agent === 'opencode') return { kind: 'harbor-prepare', issue: reliability
          ? 'DEVICE_HARBOR_RELIABILITY_AGENT_UNSUPPORTED' : 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE' };
        kind = 'opencode';
        adapter = reliability ? 'reliability.agents:ReliableOpenCodeMounted' : harborHarness.opencode;
        validate = () => checkOpenCode(openCode, openCodeModel, agent, model, signal);
      } else if (platform === 'xiaoo' && agent === 'xiaoo') {
        kind = agent;
        adapter = reliability ? 'reliability.agents:ReliableXiaoOMounted' : harborHarness.xiaoo;
        validate = () => checkXiaoO(script, model, signal);
      } else if (platform === 'openjiuwen' && agent === 'jiuwenswarm') {
        kind = agent;
        adapter = reliability ? 'reliability.agents:ReliableJiuwenSwarm' : harborHarness.jiuwen;
        validate = () => resolveJiuwen(model, signal, { verifyCatalog: true });
      } else if (platform === 'openjiuwen' && isEnterpriseEvaluationAgent(agent)) {
        kind = 'jiuwenswarm-enterprise';
        adapter = reliability ? 'jiuwen_enterprise_agent:ReliableJiuwenEnterprise' : harborHarness.enterprise;
        validate = () => checkEnterprise(script, agent, model, signal);
      } else {
        return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_AGENT_OR_MODEL_UNAVAILABLE' };
      }

      const runtime = await prepare(signal, async () => {
        await validate();
        await verifyAssets(script, kind);
      });

      if (reliability) {
        const catalogOutput = await probe(runtime.python, [script, 'reliability-catalog'], { signal, timeout: 10_000 });
        if (!catalogOutput) {
          return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_RELIABILITY_UNAVAILABLE' };
        }
        let catalogVersion: unknown;
        try {
          catalogVersion = (JSON.parse(catalogOutput) as { version?: unknown })?.version;
        } catch {
          catalogVersion = undefined;
        }
        if (typeof catalogVersion !== 'string' || !catalogVersion) {
          return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_RELIABILITY_UNAVAILABLE' };
        }
        if (catalogVersion !== reliability.catalogVersion) {
          return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_RELIABILITY_VERSION_MISMATCH' };
        }
      }

      if (kind === 'jiuwenswarm-enterprise') await prepareEnterprise(runtime.python, script, agent, signal);
      const checkArgs = [
        script, 'check-agent', kind,
        ...(reliability ? ['--reliability', '--catalog-version', reliability.catalogVersion] : []),
        '--', model,
      ];
      const checked = await probe(runtime.python, checkArgs, {
        signal, timeout: 20_000,
        ...(kind === 'jiuwenswarm-enterprise' && agent !== kind && { env: { ...process.env, INSIGHT_HARBOR_ENTERPRISE_AGENT: agent } }),
      });
      if (!checked) return { kind: 'harbor-prepare', issue: kind === 'jiuwenswarm'
        ? 'DEVICE_HARBOR_JIUWEN_RUNTIME_UNAVAILABLE' : 'DEVICE_HARBOR_AGENT_CONFIGURATION_UNAVAILABLE' };
      try {
        const parsed = JSON.parse(checked) as { ready?: unknown; issue?: unknown };
        if (parsed.ready === false) {
          return {
            kind: 'harbor-prepare',
            issue: typeof parsed.issue === 'string' && /^DEVICE_HARBOR_[A-Z0-9_]{1,64}$/.test(parsed.issue)
              ? parsed.issue
              : 'DEVICE_HARBOR_AGENT_CONFIGURATION_UNAVAILABLE',
          };
        }
      } catch {
        // Non-JSON exit-0 output from legacy probes is treated as ready.
      }

      const schema = await probe(runtime.binary, ['agent', 'schema', adapter, '--json'], {
        signal, timeout: 10_000, env: { ...process.env, PYTHONPATH: dirname(script), LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
      });
      if (!schema) return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_ADAPTER_UNAVAILABLE' };
      return { kind: 'harbor-prepare', ...(reliability && {
        reliability: { protocol: harborReliabilityProtocol, catalogVersion: reliability.catalogVersion },
      }) };
    } catch (error) {
      signal.throwIfAborted();
      const code = error instanceof Error ? error.message : '';
      return {
        kind: 'harbor-prepare',
        issue: code === 'DEVICE_OPENCODE_AGENT_UNAVAILABLE'
          ? 'DEVICE_HARBOR_OPENCODE_AGENT_UNAVAILABLE'
          : /^DEVICE_HARBOR_[A-Z0-9_]+$/.test(code) ? code : 'DEVICE_HARBOR_PREPARATION_FAILED',
      };
    }
  };
}

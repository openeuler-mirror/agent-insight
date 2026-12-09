import { dirname } from 'node:path';
import type { HarborPreparationInput, HarborPreparationResult } from '../../../../../packages/core/foundation/device-protocol/benchmark-execution';
import { isEnterpriseEvaluationAgent } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { DevicePlatformReport } from '../../../../../packages/core/foundation/device-management/device-lifecycle-service';
import {
  detectDevicePlatforms, resolveHarborJiuwenModel, resolveHarborOpenCodeModel, resolveMountedHarborOpenCode,
} from './device-platforms';
import { probeCommand } from './environment-probe';
import { verifyHarborAgentAssets } from './harbor-assets';
import type { HarborRuntime } from './harbor-runtime';

const adapters: Readonly<Record<string, string>> = {
  opencode: 'opencode_v2:OpenCodeV2',
  xiaoo: 'xiaoo_agent:XiaoO',
  jiuwenswarm: 'jiuwen_agent:JiuwenSwarm',
  'jiuwenswarm-enterprise': 'jiuwen_enterprise_agent:JiuwenEnterprise',
};

const reliableAdapters: Readonly<Record<string, string>> = {
  xiaoo: 'reliability.agents:ReliableXiaoOMounted',
  jiuwenswarm: 'reliability.agents:ReliableJiuwenSwarm',
  'jiuwenswarm-enterprise': 'jiuwen_enterprise_agent:ReliableJiuwenEnterprise',
};

export interface HarborPreparationDependencies {
  script: string;
  openCode?: string;
  model?: string;
  prepare(signal: AbortSignal): Promise<HarborRuntime>;
  detectPlatforms?(binary: string | undefined, configuredModel: string | undefined, script?: string): Promise<DevicePlatformReport>;
  verifyAssets?(script: string, agent: string): Promise<void>;
  resolveMountedOpenCode?: typeof resolveMountedHarborOpenCode;
  resolveOpenCodeModel?: typeof resolveHarborOpenCodeModel;
  resolveJiuwenModel?: typeof resolveHarborJiuwenModel;
  prepareEnterprise?(python: string, script: string, agent: string, signal: AbortSignal): Promise<void>;
  probe?: typeof probeCommand;
}

/** Create the Harbor environment precheck handler for `harbor-prepare` commands. */
export function createHarborPreparationCheck(deps: HarborPreparationDependencies) {
  const detect = deps.detectPlatforms ?? detectDevicePlatforms;
  const verifyAssets = deps.verifyAssets ?? verifyHarborAgentAssets;
  const mountedOpenCodeResolver = deps.resolveMountedOpenCode ?? resolveMountedHarborOpenCode;
  const openCodeModelResolver = deps.resolveOpenCodeModel ?? resolveHarborOpenCodeModel;
  const jiuwenModelResolver = deps.resolveJiuwenModel ?? resolveHarborJiuwenModel;
  const probe = deps.probe ?? probeCommand;

  return async (input: HarborPreparationInput, signal: AbortSignal): Promise<HarborPreparationResult> => {
    try {
      const openCode = input.platform === 'opencode';
      const mountedOpenCode = openCode && input.agent !== 'opencode';
      const enterprise = input.platform === 'openjiuwen' && isEnterpriseEvaluationAgent(input.agent);
      const kind = openCode ? 'opencode' : enterprise ? 'jiuwenswarm-enterprise' : input.agent;
      if (input.reliability && (
        (openCode && !mountedOpenCode) ||
        (!mountedOpenCode && kind !== 'xiaoo' && kind !== 'jiuwenswarm' && !enterprise)
      )) {
        return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_RELIABILITY_AGENT_UNSUPPORTED' };
      }

      const detected = await detect(deps.openCode, deps.model, deps.script);
      const platform = detected.find(item => item.id === input.platform);
      const models = input.platform === 'openjiuwen'
        ? platform?.benchmarkAgents?.find(item => item.id === input.agent ||
          input.agent === 'jiuwenswarm-enterprise' && item.id === process.env.INSIGHT_HARBOR_ENTERPRISE_AGENT)?.models
        : openCode || input.agent === input.platform ? platform?.models : undefined;
      const adapter = input.reliability
        ? (mountedOpenCode ? 'reliability.agents:ReliableOpenCodeMounted' : reliableAdapters[kind])
        : (mountedOpenCode ? 'opencode_v2:OpenCodeMounted' : adapters[kind]);
      if (!adapter || !models?.includes(input.model)) {
        return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_AGENT_OR_MODEL_UNAVAILABLE' };
      }

      await verifyAssets(deps.script, kind);
      if (mountedOpenCode) {
        await mountedOpenCodeResolver(deps.openCode, input.agent.replace(/^opencode-host\./, ''), input.model, signal);
      } else if (openCode) {
        await openCodeModelResolver(deps.openCode, input.model, signal);
      } else if (kind === 'jiuwenswarm') {
        await jiuwenModelResolver(input.model, signal);
      }

      const runtime = await deps.prepare(signal);
      if (input.reliability) {
        const catalogOutput = await probe(runtime.python, [deps.script, 'reliability-catalog'], { signal, timeout: 10_000 });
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
        if (catalogVersion !== input.reliability.catalogVersion) {
          return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_RELIABILITY_VERSION_MISMATCH' };
        }
      }

      if (enterprise && deps.prepareEnterprise) {
        await deps.prepareEnterprise(runtime.python, deps.script, input.agent, signal);
      }

      const checkArgs = [
        deps.script, 'check-agent', kind,
        ...(input.reliability ? ['--reliability', '--catalog-version', input.reliability.catalogVersion] : []),
        '--', input.model,
      ];
      const checked = await probe(runtime.python, checkArgs, {
        signal, timeout: 20_000,
        ...(enterprise && input.agent !== kind && { env: { ...process.env, INSIGHT_HARBOR_ENTERPRISE_AGENT: input.agent } }),
      });
      if (!checked) return { kind: 'harbor-prepare', issue: 'DEVICE_HARBOR_AGENT_CONFIGURATION_UNAVAILABLE' };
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
        signal, timeout: 10_000, env: { ...process.env, PYTHONPATH: dirname(deps.script), LITELLM_LOCAL_MODEL_COST_MAP: 'True' },
      });
      return { kind: 'harbor-prepare', ...(!schema && { issue: 'DEVICE_HARBOR_ADAPTER_UNAVAILABLE' }) };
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

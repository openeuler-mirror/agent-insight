import { calculationTool } from '../../../../packages/core/foundation/agent-runtime/adapters/calculate';
import { createToolAgentRuntime } from '../../../../packages/core/foundation/agent-runtime/adapters/tool-agent';
import type { RegisteredModels } from '../../../../packages/core/diagnosis/interfaces/internal/registered-models';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import type { AgentRuntimeProvider } from '../../../../packages/core/foundation/agent-runtime';
import { diagnosisError } from '../../../../packages/core/diagnosis/validation/diagnosis-input';
import type { Logger } from '../../../../packages/core/foundation/common/logging/logger';
import type { WorkspaceContext } from '../../../../packages/core/foundation/common/context/call-context';
import { createDiagnosisModel, registeredDiagnosisCompletion, usesRegisteredDiagnosisModel } from '../../../../packages/core/diagnosis/adapters/diagnosis-model';
import { createDiagnosisServices } from '../../../../packages/core/diagnosis/application/diagnosis-services';
import { collectDiagnosisSkills, resolveDiagnosisSkill } from '../../../../packages/core/diagnosis/application/analyze-trace';
import type { DiagnosisPlugin, DiagnosisPluginRegistry } from '../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import type { DiagnosisSkillBaseline } from '../../../../packages/core/diagnosis/interfaces/diagnosis-service';
import type { ObservationExecutionProjection } from '../../../../packages/core/observation/interfaces/observation-browser-service';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import { createDiagnosisPluginRegistry } from '../../../../extensions/diagnosis/analyzers/registry';

const load = createRequire(__filename);
const defaultPath = resolve(__dirname, '../../../../extensions/diagnosis/analyzers/registry.json');
interface Dependencies { runtime: AgentRuntimeProvider; logger: Logger; instanceId: string }
interface PluginDependencies extends Dependencies {
  identify: ObservationExecutionProjection['identify'];
  resolveSkills?: (context: WorkspaceContext, spans: readonly ObservationSpan[]) => Promise<DiagnosisSkillBaseline[]>;
}
interface Registration { key: string; entry: string; factory: string; default?: boolean }
interface RegistrySnapshot { path: string; entries: readonly Registration[] }

function readRegistry(path: string): RegistrySnapshot {
  const entries: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.key !== 'string' ||
    typeof entry.entry !== 'string' || !/^[a-zA-Z0-9_-]+\/index\.ts$/.test(entry.entry) || !/^[a-zA-Z][a-zA-Z0-9_]+$/.test(entry.factory)) ||
    new Set(entries.map(entry => entry.key)).size !== entries.length || entries.filter(entry => entry.default === true).length > 1 || entries.some(entry => entry.default !== undefined && typeof entry.default !== 'boolean'))
    throw new Error('Invalid or duplicate diagnosis analyzer registration.');
  return { path, entries: entries as Registration[] };
}

function loadPlugins(options: PluginDependencies, registry: RegistrySnapshot, registeredRuntime?: AgentRuntimeProvider): DiagnosisPluginRegistry {
  return createDiagnosisPluginRegistry(registry.entries.map(entry => {
    const factory = load(resolve(dirname(registry.path), entry.entry))[entry.factory] as ((input: PluginDependencies) => DiagnosisPlugin) | undefined;
    if (typeof factory !== 'function') throw new Error('The diagnosis plugin factory is unavailable.');
    const plugin = factory(options);
    if (plugin.descriptor.ref.key !== entry.key) throw new Error('The diagnosis plugin identity does not match its registration.');
    if (!registeredRuntime || !plugin.descriptor.requiresModel) return plugin;
    const registered = factory({ ...options, runtime: registeredRuntime });
    return {
      descriptor: plugin.descriptor,
      supportsSavedScan: plugin.supportsSavedScan,
      analyze(context, input, host) {
        const selected = usesRegisteredDiagnosisModel(input.modelKey) ? registered : plugin;
        return selected.analyze(context, input, host);
      },
    } satisfies DiagnosisPlugin;
  }));
}

export function composeDiagnosisPlugins(options: PluginDependencies, registryPath = defaultPath): DiagnosisPluginRegistry {
  return loadPlugins(options, readRegistry(registryPath));
}

export function selectDefaultDiagnosisAnalyzer(registry: DiagnosisPluginRegistry, key?: string) {
  const entries = registry.list();
  const selected = key === undefined ? entries.length === 1 ? entries[0] : undefined : entries.find(entry => entry.ref.key === key);
  if (!selected) throw new Error('Configure one registered default diagnosis analyzer.');
  return selected.ref;
}

/** Assemble the account-bound runtime with the diagnosis calculation tool. */
export function createRegisteredDiagnosisRuntime(models: RegisteredModels, logger: Logger, instanceId: string) {
  return createToolAgentRuntime({ complete: registeredDiagnosisCompletion(models), tools: [calculationTool], logger, instanceId });
}

/** Select concrete host implementations; diagnosis execution rules remain in E2. */
export function composeDiagnosis(options: Omit<Parameters<typeof createDiagnosisServices>[0], 'model' | 'plugins' | 'defaultAnalyzer'> & {
  runtime?: AgentRuntimeProvider;
  models?: RegisteredModels;
  registryPath?: string;
  defaultAnalyzerKey?: string;
}) {
  const { logger, instanceId } = options;
  const registry = readRegistry(options.registryPath ?? defaultPath);
  const model = createDiagnosisModel(options);
  const runtime: AgentRuntimeProvider = options.runtime ?? {key:'unavailable',version:'1',toolProtocol:'native',
    async run(){throw diagnosisError('DIAGNOSIS_MODEL_REQUIRED','unavailable','Configure the platform OpenCode runtime before starting diagnosis.');}};
  const analyzerOptions = { runtime, logger, instanceId };
  const plugins = loadPlugins({
    ...analyzerOptions,
    identify: options.projection.identify,
    resolveSkills: async (context, spans) => (await Promise.all(collectDiagnosisSkills(spans)
      .map(skill => resolveDiagnosisSkill(context, skill, options.readSkillDigest)))).filter(skill => skill !== undefined),
  }, registry, options.models && createRegisteredDiagnosisRuntime(options.models, logger, instanceId));
  const defaultAnalyzer = selectDefaultDiagnosisAnalyzer(plugins, options.defaultAnalyzerKey ?? registry.entries.find(entry => entry.default)?.key);
  return createDiagnosisServices({ ...options, model, plugins, defaultAnalyzer });
}

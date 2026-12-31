import type { DiagnosisPlugin, DiagnosisPluginRegistry } from '../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import { validPluginKey, validateOptionsSchema } from '../../../packages/core/diagnosis/validation/diagnosis-plugin-input';
export function createDiagnosisPluginRegistry(plugins: readonly DiagnosisPlugin[]): DiagnosisPluginRegistry {
  const entries = new Map<string, DiagnosisPlugin>();
  for (const plugin of plugins) {
    const d = plugin.descriptor;
    if (d.protocolVersion !== 1 || !validPluginKey(d.ref.key) || !validPluginKey(d.ref.version) || !/^[a-f0-9]{64}$/.test(d.digest) ||
      typeof d.title.zh !== 'string' || !d.title.zh || typeof d.title.en !== 'string' || !d.title.en || typeof d.requiresModel !== 'boolean' || d.optionsSchema.type !== 'object' || !Array.isArray(d.requiredEvidence) || d.requiredEvidence.some(k => !validPluginKey(k)) ||
      !validPluginKey(d.report.type) || !validPluginKey(d.report.version) || !validPluginKey(d.report.renderer) ||
      typeof plugin.analyze !== 'function' || entries.has(d.ref.key)) throw new Error('Invalid or duplicate diagnosis plugin registration.');
    validateOptionsSchema(d.optionsSchema);
    const descriptor = JSON.parse(JSON.stringify(d)) as typeof d;
    entries.set(d.ref.key, { descriptor, supportsSavedScan: plugin.supportsSavedScan, restoreLinks: plugin.restoreLinks?.bind(plugin), analyze: plugin.analyze.bind(plugin) });
  }
  return {
    list: () => [...entries.values()].map(p => structuredClone(p.descriptor)),
    get: ref => { const p = entries.get(ref.key); return p && p.descriptor.ref.version === ref.version ? { ...p, descriptor: structuredClone(p.descriptor) } : undefined; },
  };
}

import { loadBuiltinSkills } from '../../../../packages/core/foundation/agent-runtime/adapters/builtin-skills';
import diagnosis from '../../../../extensions/diagnosis/skills/registry.json';
import evaluation from '../../../../extensions/evaluation/skills/registry.json';
import optimization from '../../../../extensions/optimization/skills/registry.json';

export function loadPlatformSkills() {
  return {
    diagnosis: loadBuiltinSkills(new URL('../../../../extensions/diagnosis/skills/', import.meta.url), diagnosis),
    evaluation: loadBuiltinSkills(new URL('../../../../extensions/evaluation/skills/', import.meta.url), evaluation),
    optimization: loadBuiltinSkills(new URL('../../../../extensions/optimization/skills/', import.meta.url), optimization),
  };
}

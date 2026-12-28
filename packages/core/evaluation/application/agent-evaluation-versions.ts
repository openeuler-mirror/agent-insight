import { createHash } from 'node:crypto';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { EvaluationAsset } from '../interfaces/evaluation-service';
import { experimentError } from '../validation/experiment-input';
import type { SettingDocument } from '../../foundation/settings/setting-service';
import type {
  AgentEvaluationVersion, AgentEvaluationVersionService, EvaluationAgentIdentity,
} from '../interfaces/agent-evaluation-version-service';
import { evaluationOperationKey, requestError } from '../validation/evaluation-request-input';
import type { AgentEvaluationVersionState } from '../interfaces/internal/agent-evaluation-versions';

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function identity({ platform, agentName }: EvaluationAgentIdentity): EvaluationAgentIdentity {
  const framework = field(platform, 100, false).toLowerCase();
  const name = field(agentName, 200, false);
  const lower = name.toLowerCase();
  if (framework === 'xiaoo' && lower === 'defaultagent') return { platform: framework, agentName: 'xiaoo' };
  if (['pi-mcts', 'xiao-mcts'].includes(framework) && framework === lower) {
    return { platform: framework, agentName: 'mcts-coordinator' };
  }
  return { platform: framework, agentName: name };
}

function field(value: string | undefined, max: number, optional: true): string | undefined;
function field(value: string | undefined, max: number, optional: false): string;
function field(value: string | undefined, max: number, optional: boolean): string | undefined {
  const text = typeof value === 'string' ? value.trim() : '';
  if ((value !== undefined && typeof value !== 'string') || (!text && !optional) || text.length > max || text.includes('\0')) {
    throw requestError('AGENT_EVALUATION_VERSION_INVALID', 'invalid-input', 'Provide a valid Agent identity and version details.');
  }
  return text || undefined;
}

export function agentEvaluationVersionAssetId(agent: EvaluationAgentIdentity) {
  return 'agent-' + digest([agent.platform, agent.agentName]);
}

function baseline(agent: EvaluationAgentIdentity): AgentEvaluationVersion {
  const id = agentEvaluationVersionAssetId(agent);
  return { id, revision: '1', digest: 'sha256:' + digest([id, '1']), source: 'baseline' };
}

export async function validateAgentVersion(context: WorkspaceContext, agent: EvaluationAgentIdentity,
  reference: EvaluationAsset, versions?: Pick<AgentEvaluationVersionService, 'listVersions'>) {
  const history = await versions?.listVersions(context, agent);
  const { id, revision, digest } = reference;
  if (!history?.versions.some(item => item.id === id && item.revision === revision && item.digest === digest)) {
    throw experimentError('EXPERIMENT_AGENT_VERSION_UNAVAILABLE', 'invalid-input', 'The selected evaluation version is unavailable for this Agent.');
  }
}

export function createAgentEvaluationVersions(
  document: (agent: EvaluationAgentIdentity) => SettingDocument<AgentEvaluationVersionState>,
  now = () => new Date(),
): AgentEvaluationVersionService {
  return {
    async listVersions(context, value) {
      const agent = identity(value);
      const state = await document(agent).read(context);
      return { agent, versions: [...state.map(item => item.version).reverse(), baseline(agent)] };
    },
    async registerVersion(context, draft, key) {
      const agent = identity(draft);
      const note = field(draft.note, 2000, false);
      const externalVersion = field(draft.externalVersion, 200, true);
      const keyDigest = digest(evaluationOperationKey(key));
      const updated = await document(agent).update(context, current => {
        const prior = current.find(item => item.keyDigest === keyDigest);
        if (prior) {
          if (prior.version.note !== note || prior.version.externalVersion !== externalVersion) {
            throw requestError('AGENT_EVALUATION_VERSION_KEY_CONFLICT', 'conflict', 'This operation key already registered a different Agent version.');
          }
          return current;
        }
        const id = agentEvaluationVersionAssetId(agent);
        const revision = String(current.length + 2);
        const registeredAt = now().toISOString();
        const version: AgentEvaluationVersion = {
          id, revision, source: 'declaration', note, ...(externalVersion && { externalVersion }), registeredAt,
          digest: 'sha256:' + digest([id, revision, note, externalVersion, registeredAt]),
        };
        return [...current, { keyDigest, version }];
      });
      return updated.find(item => item.keyDigest === keyDigest)!.version;
    },
  };
}

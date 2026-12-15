import type { CallContext } from '../../foundation/common/context/call-context';
import { createSettingDocument } from '../../foundation/settings/adapters/setting-transactions';
import type { TransactionRunner } from '../../foundation/storage/interfaces/transactional/session';
import { agentEvaluationVersionAssetId, createAgentEvaluationVersions } from '../application/agent-evaluation-versions';
import type { AgentEvaluationVersionState } from '../interfaces/internal/agent-evaluation-versions';

export function createAgentEvaluationVersionStorage(runner: TransactionRunner<CallContext>) {
  return createAgentEvaluationVersions(agent => createSettingDocument<AgentEvaluationVersionState>(
    runner, 'eval:' + agentEvaluationVersionAssetId(agent), 'principal', () => [],
  ));
}

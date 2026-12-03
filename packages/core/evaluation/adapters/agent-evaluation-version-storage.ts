import type { CallContext } from '../../foundation/common/context/call-context';
import { createSettingDocument } from '../../foundation/settings/adapters/setting-transactions';
import type { TransactionRunner } from '../../foundation/storage/storage-interfaces/transaction-session';
import {
  agentEvaluationVersionAssetId, createAgentEvaluationVersions, type AgentEvaluationVersionState,
} from '../application/agent-evaluation-versions';

export function createAgentEvaluationVersionStorage(runner: TransactionRunner<CallContext>) {
  return createAgentEvaluationVersions(agent => createSettingDocument<AgentEvaluationVersionState>(
    runner, 'eval:' + agentEvaluationVersionAssetId(agent), 'principal', () => [],
  ));
}

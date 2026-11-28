import type {
  StorageAdapterProviders, StorageOperation, StorageOperationRegistry, StorageTransactionFailure,
} from '../../../../../packages/core/foundation/storage';
import type { WorkspaceContext } from '../../../../../packages/core/foundation/common/context/call-context';

type SaveInput = { id: string; expectedRevision: string };
type Version = { revision: string };
type Catalog = {
  'asset.head': StorageOperation<'snapshot', 'workspace', { id: string }, Version>;
  'asset.save': StorageOperation<'transaction', 'workspace', SaveInput, Version>;
  'index.append': StorageOperation<'analytical-append', 'workspace', { id: string; digest: string }, void>;
};

declare const registry: StorageOperationRegistry<Catalog>;
declare const context: WorkspaceContext;
declare const failure: StorageTransactionFailure;
declare const providers: StorageAdapterProviders<Catalog, {
  transactional: { dsn: string };
  analytical: { origin: string };
  artifacts: { directory: string };
  cache: { maxEntries: number };
}>;

const snapshot = registry['asset.head'];
const write = registry['asset.save'];
const index = registry['index.append'];
const directory: string = '/shared';
void providers.artifacts.createStore({ directory });
// @ts-expect-error 初始化产物存储只需要本组件的配置。
void providers.artifacts.createStore({ dsn: 'test' });
void providers.transactional.createMaintenance({ dsn: 'test' });
// @ts-expect-error 产物存储不需要提供数据库迁移接口。
void providers.artifacts.createMaintenance({ directory });

const snapshotKind: 'snapshot' = snapshot.kind;
const writeInput: SaveInput = write.parseInput({ id: 'asset', expectedRevision: 'r1' });
void snapshotKind;
void writeInput;
void index.handler.contract.identifyReplay(index.parseInput({ id: 'batch', digest: 'sha256:example' }));
// @ts-expect-error 批写声明的是发布时机，不是分析查询的一致性。
void index.handler.contract.consistency;

// @ts-expect-error 只读操作不接受写入处理器。
const badReadHandler: typeof snapshot.handler = write.handler;
void badReadHandler;

declare const readSession: Parameters<typeof snapshot.handler.run>[1];
void snapshot.handler.run(context, readSession, { id: 'asset' });
// @ts-expect-error 操作验证后仍须带受信任的工作区上下文。
void snapshot.handler.run({ principalId: 'p', requestId: 'r' }, readSession, { id: 'asset' });

if (failure.code === 'STORAGE_COMMIT_UNKNOWN') {
  const unknown: 'unknown' = failure.outcome;
  void unknown;
  // @ts-expect-error 未知提交不能作为确认已回滚处理。
  const rolledBack: 'not-committed' = failure.outcome;
  void rolledBack;
}
if (failure.code === 'STORAGE_TRANSACTION_NOT_COMMITTED') {
  const notCommitted: 'not-committed' = failure.outcome;
  void notCommitted;
  void failure.reason;
}

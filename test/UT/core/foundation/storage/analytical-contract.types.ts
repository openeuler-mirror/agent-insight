import type { WorkspaceContext } from '../../../../../packages/core/foundation/common/context/call-context';
import type { AnalyticalHandlers } from '../../../../../packages/core/foundation/storage/storage-interfaces/analytical';
import type { StorageOperation } from '../../../../../packages/core/foundation/storage/storage-interfaces/operations';

type Batch = { id: string; revision: string; checksum: string };
type Page = { readonly ids: readonly string[]; readonly cursor?: string };

interface ExampleOperations {
  'facts.page': StorageOperation<'analytical-query', 'workspace', { cursor?: string }, Page>;
  'facts.append': StorageOperation<'analytical-append', 'workspace', Batch, void>;
  'facts.remove': StorageOperation<'analytical-delete', 'workspace', { batchId: string }, { receiptId: string }>;
  'batch.status': StorageOperation<'snapshot', 'workspace', { batchId: string }, boolean>;
}

export function checkAnalyticalRegistration(
  page: (context: WorkspaceContext, input: { cursor?: string }) => Promise<Page>,
  append: (context: WorkspaceContext, input: Batch) => Promise<void>,
  remove: (context: WorkspaceContext, input: { batchId: string }) => Promise<{ receiptId: string }>,
): AnalyticalHandlers<ExampleOperations> {
  return {
    'facts.page': {
      contract: { consistency: 'stable', binding: 'cursor' },
      run: page,
    },
    'facts.append': {
      contract: {
        identifyReplay: input => ({ key: input.id, revision: input.revision, digest: input.checksum }),
        publication: 'explicit',
      },
      run: append,
    },
    'facts.remove': {
      contract: { completion: 'accepted' },
      run: remove,
    },
  };
}

export function checkAnalyticalBoundary(handlers: AnalyticalHandlers<ExampleOperations>, context: WorkspaceContext): void {
  // @ts-expect-error 事务快照只能按事务宿主的注册契约装配。
  void handlers['batch.status'];
  // @ts-expect-error 分析写操作要求声明重放标识和可见时机。
  const appendContract: AnalyticalHandlers<ExampleOperations>['facts.append']['contract'] = { consistency: 'latest' };
  // @ts-expect-error 只有固定修订或游标绑定才能声明稳定读取。
  const pageContract: AnalyticalHandlers<ExampleOperations>['facts.page']['contract'] = { consistency: 'stable' };
  // @ts-expect-error 批次标识和摘要由已登记操作的输入契约决定。
  void handlers['facts.append'].run(context, { id: 'example' });
  void appendContract;
  void pageContract;
}

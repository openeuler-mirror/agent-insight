import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { WorkbenchQualityRecords } from '../interfaces/internal/workbench-quality-records';
import { requestError } from '../validation/evaluation-request-input';

const notFound = () => requestError('EVALUATION_RECORD_NOT_FOUND', 'not-found', '未找到已完成的评测记录。');

export function createEvaluationRecordReader(records: Pick<WorkbenchQualityRecords, 'get'>) {
  return {
    async readRecord(context: WorkspaceContext, id: string) {
      const record = await records.get(context, id).catch((error: unknown) => {
        if (error instanceof ApplicationError && error.definition.code === 'WORKBENCH_QUALITY_NOT_FOUND') throw notFound();
        throw error;
      });
      if (record.kind !== 'static' || record.asset.version < 1) throw notFound();
      return { evaluation: { skillName: record.asset.name, version: record.asset.version } };
    },
  };
}

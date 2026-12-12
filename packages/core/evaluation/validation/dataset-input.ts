import type { DatasetDraft, DatasetMetadata } from '../interfaces/dataset-service';
import type { ErrorCategory } from '../../foundation/common/errors/error-code';
import { ApplicationError } from '../../foundation/common/errors/runtime';

export const defaultMaxDatasetBytes = 64 * 1024 ** 2;

export function datasetError(code: string, category: ErrorCategory, safeMessage: string) {
  return new ApplicationError({ code, category, safeMessage, retryable: false });
}

export function serializeDatasetDocument(document: DatasetDraft, maxBytes = defaultMaxDatasetBytes): string {
  const serialized = JSON.stringify(document);
  if (Buffer.byteLength(serialized) > maxBytes) {
    throw datasetError('DATASET_PAYLOAD_TOO_LARGE', 'payload-too-large', '评测集超过大小限制。');
  }
  return serialized;
}

export function validateDatasetMetadata(value: unknown): DatasetMetadata {
  const invalid = () => datasetError('DATASET_METADATA_INVALID', 'invalid-content', '请仅提交生成数据集的名称与描述。');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const { name, description, ...other } = value as Record<string, unknown>;
  if (Object.keys(other).length || typeof name !== 'string' || !name.trim() || name.includes('\0') || name.length > 50 ||
    (description !== undefined && (typeof description !== 'string' || description.includes('\0') || description.length > 200))) throw invalid();
  return { name: name.trim(), ...(description !== undefined && { description: description.trim() }) };
}

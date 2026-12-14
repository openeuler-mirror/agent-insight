import { ApplicationError } from '../../common/errors/runtime';
import type { StorageTransactionFailure } from '../interfaces/transactional/store';

type FailureDetails = Omit<Extract<StorageTransactionFailure, { code: 'STORAGE_TRANSACTION_NOT_COMMITTED' }>, keyof Error>;
type NotCommittedReason = FailureDetails['reason'];

type Detail = {
  readonly code: StorageTransactionFailure['code'];
  readonly outcome: 'not-committed' | 'unknown';
  readonly reason?: NotCommittedReason | 'stale-version' | 'conflicting-identity';
};

function field(input: unknown, name: string): string | undefined {
  if (typeof input !== 'object' || input === null) return;
  const value = Object.getOwnPropertyDescriptor(input, name)?.value;
  return typeof value === 'string' ? value : undefined;
}

function driverCode(error: unknown) {
  return field(error, 'code') ?? field(error, 'sqlstate');
}

export function hasStorageUniqueConflict(error: unknown, constraint?: string): boolean {
  const first = driverCode(error);
  if (first === 'STORAGE_WRITE_CONFLICT') {
    if (error instanceof ApplicationError && error.cause) return hasStorageUniqueConflict(error.cause, constraint);
    return !constraint && field(error, 'reason') === 'conflicting-identity';
  }
  return first === '23505' && (!constraint || field(error, 'constraint') === constraint);
}

function makeFailure<D extends Detail>(detail: D, cause?: unknown): ApplicationError & D {
  const category = detail.code === 'STORAGE_WRITE_CONFLICT' ? 'conflict'
    : detail.reason === 'storage-error' ? 'internal' : 'unavailable';
  const message = detail.code === 'STORAGE_COMMIT_UNKNOWN' ? '无法确认事务是否已提交，请使用原操作编号查询结果。'
    : detail.code === 'STORAGE_WRITE_CONFLICT' ? '写入与已有数据冲突。'
    : detail.reason === 'schema-incompatible' ? '事务数据库的表结构版本与服务不匹配。'
    : '事务未提交，请检查服务状态后重试。';
  const retryable = detail.outcome === 'not-committed' && category === 'unavailable' &&
    detail.reason !== 'schema-incompatible' && detail.reason !== 'cancelled';
  return Object.assign(new ApplicationError({ code: detail.code, category, retryable, safeMessage: message }, { cause }), detail);
}

export function storageSchemaIncompatible(cause?: unknown) {
  return makeFailure({ code: 'STORAGE_TRANSACTION_NOT_COMMITTED', outcome: 'not-committed', reason: 'schema-incompatible' }, cause);
}

export function storageTransactionRolledBack() {
  return makeFailure({ code: 'STORAGE_TRANSACTION_NOT_COMMITTED', outcome: 'not-committed', reason: 'storage-error' });
}

export function normalizeStorageTransactionFailure(error: unknown, phase: 'connect' | 'begin' | 'work' | 'commit', cancelled = false) {
  const code = driverCode(error);
  const disconnected = !code || code.startsWith('08') || ['57P01', '57P02', '57P03', 'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH',
    'ETIMEDOUT', 'EPIPE', 'ENOTFOUND'].includes(code);
  if (phase === 'commit' && (disconnected || code === '40003' || code === '57014')) {
    return makeFailure({ code: 'STORAGE_COMMIT_UNKNOWN', outcome: 'unknown' }, error);
  }
  if (code === '23505' || code === '23P01') {
    return makeFailure({ code: 'STORAGE_WRITE_CONFLICT', outcome: 'not-committed', reason: 'conflicting-identity' }, error);
  }
  let reason: NotCommittedReason = 'storage-error';
  if (cancelled) reason = 'cancelled';
  else if (code === '40001') reason = 'serialization';
  else if (code === '40P01') reason = 'deadlock';
  else if (code === '55P03') reason = 'lock-timeout';
  else if (code === '57014') reason = 'timeout';
  else if (disconnected || phase === 'connect') reason = 'unavailable';
  return makeFailure({ code: 'STORAGE_TRANSACTION_NOT_COMMITTED', outcome: 'not-committed', reason }, error);
}

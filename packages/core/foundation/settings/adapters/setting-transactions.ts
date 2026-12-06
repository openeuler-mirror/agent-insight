import type { CallContext } from '../../common/context/call-context';
import { registerTransactions } from '../../storage/runtime/operation-host';
import { defineStatement as statement } from '../../storage/runtime/statements';
import type { TransactionRunner, WriteSession } from '../../storage/interfaces/transactional/session';
import type { SettingDocument } from '../setting-service';

interface SettingKey {
  projectId: string;
  ownerId: string;
  key: string;
}

interface SettingRow {
  payload_json: string;
}

const keyValues = ({ projectId, ownerId, key }: SettingKey) => [projectId, ownerId, key];
const select = 'SELECT payload_json FROM platform_setting_documents WHERE project_id=$1 AND owner_id=$2 AND setting_key=$3';
const read = statement<'read', SettingKey, SettingRow>('read', 'settings.read', select, keyValues);
const lock = statement<'lock', SettingKey, SettingRow>('lock', 'settings.lock', select, keyValues);
const reserve = statement<'write', SettingKey, never>('write', 'settings.reserve', `
  INSERT INTO platform_setting_documents (project_id,owner_id,setting_key,payload_json) VALUES ($1,$2,$3,'null')
  ON CONFLICT (project_id,owner_id,setting_key) DO NOTHING`, keyValues);
const save = statement<'write', SettingKey & { payload: string }, never>('write', 'settings.save', `
  UPDATE platform_setting_documents SET payload_json=$4 WHERE project_id=$1 AND owner_id=$2 AND setting_key=$3`,
  input => [...keyValues(input), input.payload]);

export function createSettingDocument<Value>(
  runner: TransactionRunner<CallContext>, key: string, scope: 'principal' | 'project', defaults: () => Value,
  afterWrite?: (session: WriteSession, value: Value) => Promise<void>,
): SettingDocument<Value> & {
  verifyInTransaction(session: WriteSession, context: CallContext, check: (value: Value) => void): Promise<void>;
} {
  const operations = registerTransactions(runner, 'project', 'foundation.settings');
  const runRead = operations.snapshot('read', async (session, context) => value((await session.query(read, scoped(context)))[0]));
  const runUpdate = operations.transaction('update', async (session, context, apply: (current: Value) => Value) => {
    const input = scoped(context);
    const result = apply(await lockValue(session, input));
    await session.execute(save, { ...input, payload: JSON.stringify(result) });
    await afterWrite?.(session, result);
    return result;
  });

  function scoped(context: CallContext): SettingKey {
    return { projectId: context.projectId, ownerId: scope === 'principal' ? context.principalId : '', key };
  }
  function value(row: SettingRow | undefined): Value {
    return row ? JSON.parse(row.payload_json) ?? defaults() : defaults();
  }
  async function lockValue(session: WriteSession, input: SettingKey): Promise<Value> {
    await session.execute(reserve, input);
    const [row] = await session.lockRows(lock, input, 'exclusive');
    return value(row);
  }
  return {
    read: context => runRead(context),
    async verifyInTransaction(session, context, check) {
      check(await lockValue(session, scoped(context)));
    },
    update: (context, apply) => runUpdate(context, apply),
  };
}

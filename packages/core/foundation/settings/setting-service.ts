import type { CallContext } from '../common/context/call-context';

export interface SettingDocument<Value> {
  read(context: CallContext): Promise<Value>;
  update(context: CallContext, apply: (current: Value) => Value): Promise<Value>;
}

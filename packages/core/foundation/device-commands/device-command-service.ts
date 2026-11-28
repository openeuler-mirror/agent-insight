import type { CallContext } from '../common/context/call-context';
import type { ApiError } from '../common/errors/safe-error';
import type { Ack, Envelope, HandlerResult } from '../device-protocol';

export type Delivery =
  | { readonly messageId: string; readonly state: 'queued' | 'received' | 'processed' }
  | { readonly messageId: string; readonly state: 'failed'; readonly error: ApiError };

export interface DeviceCommandService {
  /** 确认持久化后返回。同一项目、设备和幂等键的重复提交返回同一命令。 */
  enqueue(context: CallContext, clientId: string, input: Envelope, key: string): Promise<{ readonly id: string }>;
  getReceipt(context: CallContext, clientId: string, messageId: string): Promise<Delivery>;
}

/** 由已绑定设备身份的入口调用。收件确认与执行结果分别登记。 */
export interface DeviceCommandDeliveryService {
  claimNext(context: CallContext, clientId: string): Promise<Envelope | null>;
  acknowledge(context: CallContext, clientId: string, messageId: string, input: Ack): Promise<Delivery>;
  complete(context: CallContext, clientId: string, messageId: string, input: HandlerResult): Promise<Delivery>;
}

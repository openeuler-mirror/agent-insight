import type { CallContext } from '../common/context/call-context';
import type { ApiError } from '../common/errors/safe-error';
import type { ArtifactRef } from '../common/shared-interfaces/artifact-ref';
import type { Ack, Envelope, HandlerResult } from '../device-protocol';

export type Delivery =
  | { readonly messageId: string; readonly state: 'queued' | 'received'; readonly resultSaved?: true }
  | { readonly messageId: string; readonly state: 'processed'; readonly result?: ArtifactRef }
  | { readonly messageId: string; readonly state: 'failed'; readonly error: ApiError };

export type DeviceCommandAck = Ack & { readonly attempt?: number; readonly resultSaved?: true };
export type DeviceCommandResult = HandlerResult & { readonly attempt?: number };
export type DeliveredCommand = Envelope & { readonly attempt: number };
export type DeviceCommandKind = Pick<Envelope, 'type' | 'version'>;

export interface DeviceCommandService {
  /** 确认持久化后返回。同一项目、设备和幂等键的重复提交返回同一命令。 */
  enqueue(context: CallContext, clientId: string, input: Envelope, key: string): Promise<{ readonly id: string }>;
  getReceipt(context: CallContext, clientId: string, messageId: string): Promise<Delivery>;
}

/** 由已绑定设备身份的入口调用。收件确认与执行结果分别登记。 */
export interface DeviceCommandDeliveryService {
  /** 已确认收件的命令由设备从本地持久记录继续处理。 */
  claimNext(context: CallContext, clientId: string, kind?: DeviceCommandKind): Promise<DeliveredCommand | null>;
  getCommand(context: CallContext, clientId: string, messageId: string): Promise<DeliveredCommand>;
  acknowledge(context: CallContext, clientId: string, messageId: string, input: DeviceCommandAck): Promise<Delivery>;
  complete(context: CallContext, clientId: string, messageId: string, input: DeviceCommandResult): Promise<Delivery>;
}

import type { Envelope } from './messages';

export interface DeviceSocketCapability {
  readonly type: string;
  readonly version: string;
  readonly inventory?: unknown;
}

export const deviceCommandReadyOperation = 'device.commands.ready';
export type DeviceCommandLane = 'standard' | 'harbor';

export interface DeviceSocketReady {
  readonly type: 'READY';
  readonly capabilities?: readonly DeviceSocketCapability[];
}

export interface DeviceSocketCommand extends Envelope {
  readonly attempt: number;
  readonly input: unknown;
}

export type DeviceSocketState = 'received' | 'processed' | 'failed';

export type DeviceSocketRequest = {
  readonly requestId: string;
  readonly commandType: string;
  readonly version: string;
  readonly messageId: string;
  readonly attempt: number;
} & (
  | { readonly type: 'ACK'; readonly receivedDigest: string }
  | { readonly type: 'PROGRESS'; readonly progress: unknown }
  | { readonly type: 'RESULT'; readonly result: unknown }
);

export interface DeviceSocketControlRequest {
  readonly type: 'REQUEST';
  readonly requestId: string;
  readonly operation: string;
  readonly version: string;
  readonly payload: unknown;
}

export interface DeviceSocketEvent {
  readonly type: 'EVENT';
  readonly operation: string;
  readonly version: string;
  readonly payload: unknown;
}

export interface DeviceSocketReceipt {
  readonly type: 'RECEIPT';
  readonly requestId: string;
  readonly state?: DeviceSocketState;
  readonly data?: unknown;
  readonly error?: { readonly code: string; readonly status: number };
}

export interface DeviceSocketCancel {
  readonly type: 'CANCEL';
  readonly messageId: string;
  readonly attempt: number;
}

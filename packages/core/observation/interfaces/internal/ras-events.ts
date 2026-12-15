import type { RasEvent, RasEventInput } from '../observation-ras-service';

export interface RasEventWithPayload {
  readonly row: RasEvent;
  readonly payload: RasEventInput['payload'];
}

import type { CallContext } from '../common/context/call-context';

export type UsageRange = '7' | '30' | '90' | 'all';
export interface UsageEvent {
  eventId: string;
  occurredAt?: string;
  featureKey: string;
  eventKey: string;
}
export interface UsageCount {
  kpis: { users: number; uses: number };
  trend: { date: string; uses: number }[];
}
export interface UsageService {
  getAccess(context: CallContext): { enabled: boolean; isAdmin: boolean };
  record(context: CallContext, events: UsageEvent[]): Promise<{ accepted: number; dropped: number }>;
  summarize(context: CallContext, range: UsageRange): Promise<UsageCount & {
    range: UsageRange; from: string | null; to: string;
    features: { featureKey: string; label: string; uses: number; users: number }[];
  }>;
  describeFeature(context: CallContext, key: string, range: UsageRange): Promise<UsageCount & {
    featureKey: string; label: string; range: UsageRange;
    behaviorBreakdown: { eventKey: string; label: string; count: number }[];
  }>;
}

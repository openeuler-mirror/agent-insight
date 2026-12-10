export type TraceSourceRef = { executionId: string; interactionIndex?: number; spanId?: string; messageIndex?: number; toolCallIndex?: number };

export interface TraceEvent {
  step_index: number; event_id: string; agent_name: string; event_type: string; status: string;
  input?: string; belief?: string; output?: string; error?: string;
  meta?: { role?: string; tool?: string | null; call_id?: string | null; source_refs?: TraceSourceRef[] };
}

export type DispositionStatus = 'reported' | 'repaired' | 'duplicate' | 'excluded';

export interface Candidate {
  candidate_id?: string;
  disposition?: { status: DispositionStatus; reason?: string; related_candidate_id?: string };
  step_index: number;
  fm_id: string;
  level: string;
  note: string;
  confirmed?: boolean;
  reason?: string;
  source?: string;
  exclusion_evidence?: Evidence[];
}

export type CandidateProgress = { candidateId: string; confirmed: boolean };

export type Evidence = { event_id: string; quote: string };

export type FindingEvidence = Evidence & { explanation?: string };

export type DevelopmentPoint = { step_index: number; event_id: string; note: string };

export type DevelopmentNode = DevelopmentPoint & { kind: string };

export type FaultDevelopment = {
  manifestation: DevelopmentPoint;
  trigger?: DevelopmentPoint;
  direct_cause?: DevelopmentPoint;
  root_cause: DevelopmentPoint | null;
  additional_points?: DevelopmentNode[];
};

export type DevelopmentCatalog = Record<string, Record<string, { category: string; label: string }>>;

export type FaultImpact = { kind: 'observed' | 'risk'; summary: string; evidence: Evidence[] };

export type Finding = {
  name: string; fm_type: string; level: string; confidence: string;
  summary?: string[];
  development: FaultDevelopment;
  impacts?: FaultImpact[];
  evidence: FindingEvidence[];
  lifecycle: 'active' | 'repaired' | 'recurred';
  silent: boolean;
  fix: { actions: { dimension: "skill" | "harness" | "tool" | "model" | "input" | "environment"; action: string }[]; verification: string };
};

export type StoredFinding = Omit<Finding, 'development'> & { development: FaultDevelopment | DevelopmentNode[] };

export interface Artifacts {
  trajectory?: { goal: string; goal_event_id?: string; events: TraceEvent[]; metadata?: { excluded_user_inputs?: TraceSourceRef[] } };
  profile?: { eventCount: number; l1Count: number; agents: Record<string, number>; tools: Record<string, number> };
  scan?: Candidate[]; review?: Candidate[];
  output?: { step_index: number; fm_list: StoredFinding[] }[];
  validation?: { passed: boolean; developmentNodes?: DevelopmentCatalog };
}

export type ModeNames = Record<string, string>;

export type RunStatus = 'queued' | 'running' | 'stopping' | 'stopped' | 'failed' | 'done';

export interface RunSummary {
  modeNames?: ModeNames;
  runId: string;
  executionId: string;
  createdAt: string;
  status: RunStatus;
  title: string;
  targeted: boolean;
  findingCount: number | null;
  modes: string[];
  trace?: { timestamp: string; agent?: string; platform?: string };
}

export interface RunActivity {
  kind?: 'tool' | 'stage';
  phase: number;
  message: string;
  at: number;
}

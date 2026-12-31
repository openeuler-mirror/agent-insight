import type { DiagnosisReportSection, DiagnosisOptions } from '../../../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service';
import type { Artifacts, CandidateProgress, Finding, ModeNames, RunStatus, TraceEvent } from './presentation';
import type { DiagnosisSkillGroup } from './diagnosis-navigation';
/** Raw artifact names and shapes belong to the selected data adapter. */
export type WorkbenchArtifactData = Readonly<Record<string, unknown>>;
export type WorkbenchStageState = 'pending' | 'queued' | 'running' | 'stopping' | 'completed' | 'failed' | 'cancelled' | 'skipped';
export interface WorkbenchActivity {
    id: string;
    stageId: string;
    at: number;
    message: string;
}
export interface WorkbenchStage {
    id: string;
    title: string;
    panelId: string;
    state: WorkbenchStageState;
    message?: string;
    startedAt?: number;
    finishedAt?: number;
}
export interface EvidenceQuote {
    quote: string;
    explanation?: string;
    step?: number;
    href?: string;
}
export interface ReportTimelineRow {
    label: string;
    note: string;
    category?: string;
    step?: number;
    linked?: boolean;
}
export type ReportBlock = {
    kind: 'text';
    content: string;
} | {
    kind: 'breadcrumbs';
    items: string[];
    label: string;
} | {
    kind: 'timeline';
    rows: ReportTimelineRow[];
    label: string;
    highlighted?: boolean;
} | {
    kind: 'fix';
    teamSuggestions?: { group: DiagnosisSkillGroup; actions: string[] }[];
    needsTeamEvidence?: boolean;
    actions: {
        label?: string;
        dimension?: string;
        text: string;
    }[];
} | {
    kind: 'evidence';
    quotes: EvidenceQuote[];
} | {
    kind: 'impacts';
    items: {
        risk: boolean;
        label: string;
        summary: string;
        evidence: EvidenceQuote[];
    }[];
} | {
    kind: 'sections';
    sections: DiagnosisReportSection[];
};
export interface FindingSection {
    title: string;
    block: ReportBlock;
}
export type BadgeTone = 'error' | 'warning' | 'success' | 'neutral' | 'tertiary';
export interface WorkbenchFinding {
    index: number;
    skillGroup?: DiagnosisSkillGroup;
    name: string;
    category: string;
    step?: number;
    severity?: {
        label: string;
        tone: BadgeTone;
    };
    summary: string[];
    badges: {
        label: string;
        tone: BadgeTone;
    }[];
    sections: FindingSection[];
    more: FindingSection[];
}
export interface WorkbenchReport {
    title: string;
    listLabel: string;
    findings: WorkbenchFinding[];
    empty?: {
        title: string;
        description: string;
    };
    introduction?: DiagnosisReportSection[];
    additional?: DiagnosisOptions;
}
export type WorkbenchPanel = {
    id: string;
    title: string;
    kind: 'trace';
    url: string;
    events: TraceEvent[];
    trajectoryReady: boolean;
    profileReady: boolean;
} | {
    id: string;
    title: string;
    kind: 'candidates';
    data: Artifacts;
    status?: RunStatus;
    progress?: CandidateProgress[];
    findings: {
        step: number;
        f: Finding;
    }[];
    names: ModeNames;
} | {
    id: string;
    title: string;
    kind: 'findings';
    report: WorkbenchReport;
} | {
    id: string;
    title: string;
    kind: 'activity';
} | {
    id: string;
    title: string;
    kind: 'message';
    message: string;
};
export interface WorkbenchSnapshot {
    stages: WorkbenchStage[];
    panels: WorkbenchPanel[];
    activities: WorkbenchActivity[];
    failure?: {
        stageId: string;
        message: string;
    };
}

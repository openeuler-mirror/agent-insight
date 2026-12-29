import type { DiagnosisRun } from '../../api/modules/diagnosis/diagnosis';
import { errorMessage, ApiRequestError } from '../../shared/errors/api-request';
import { traceDiagnosisWorkbench, type WorkbenchText } from './trace-workbench';
import { diagnosisDataProfile } from './plugin-view';
import { isTeamDiagnosis } from './team-optimization';
import { diagnosisSkillGroups } from './diagnosis-navigation';
import type { ModeNames } from './presentation';
import type { WorkbenchReport, WorkbenchSnapshot, WorkbenchStageState, WorkbenchArtifactData } from './workbench-model';
export interface DiagnosisWorkbenchProfile {
    artifactKeys: readonly string[];
    modeCatalog: boolean;
    normalize(run: DiagnosisRun | undefined, data: WorkbenchArtifactData, names: ModeNames, url: string, text: WorkbenchText, error?: string): WorkbenchSnapshot;
}
/** Static data adapters contain no React components or alternate page layouts. */
const profiles: Readonly<Record<string, DiagnosisWorkbenchProfile>> = {
    'trace-diagnosis': { artifactKeys: ['catalog', 'trajectory', 'profile', 'scan', 'review', 'output', 'validation'], modeCatalog: true, normalize: traceDiagnosisWorkbench },
    generic: { artifactKeys: [], modeCatalog: false, normalize: genericWorkbench },
};
export function diagnosisWorkbenchProfile(run: DiagnosisRun | undefined): DiagnosisWorkbenchProfile {
    const key = !run || run.diagnosisDetails ? 'trace-diagnosis' : run.protocol ? diagnosisDataProfile(run.protocol.binding.descriptor.report) : 'generic';
    return profiles[key] ?? profiles.generic;
}
export function usesStructuredTraceData(run: DiagnosisRun | undefined): boolean { return diagnosisWorkbenchProfile(run).modeCatalog; }
export function workbenchArtifactKeys(run: DiagnosisRun | undefined): readonly string[] { return diagnosisWorkbenchProfile(run).artifactKeys; }
export function buildDiagnosisWorkbench(run: DiagnosisRun | undefined, data: WorkbenchArtifactData, names: ModeNames, url: string, text: WorkbenchText, error?: string): WorkbenchSnapshot {
    const snapshot = diagnosisWorkbenchProfile(run).normalize(run, data, names, url, text, error);
    const report = snapshot.panels.find(panel => panel.kind === 'findings')?.report;
    if (run && report) {
        // The report can be sorted by severity. Eligibility refers to the original finding index.
        const findings = new Map(report.findings.map(finding => [finding.index, finding]));
        // Pinned team checks are appended after the model output and have no model artifact.
        run.findings?.forEach((item, index) => {
            if (findings.has(index) || !item.code.startsWith('TEAM_RULE_')) return;
            const [name, ...summary] = item.explanation.split('\n');
            const finding = { index, name, category: text.t('team.ruleFinding'), summary, badges: [], sections: [], more: [] };
            report.findings.push(finding);
            findings.set(index, finding);
        });
        const groups = diagnosisSkillGroups(run);
        for (const group of groups) {
            for (const { findingIndex } of group.suggestions) {
                const finding = findings.get(findingIndex);
                if (finding) finding.skillGroup = group;
            }
        }
        // Derived findings are optimization targets, not additional problems. Resolve the
        // original action positions before filtering so Harness and unresolved text survive.
        if (isTeamDiagnosis(run)) {
            const links = run.protocol?.result?.report.payload?.teamActions;
            const targets = new Map(groups.flatMap(group => group.suggestions.map(s => [s.findingIndex, group] as const)));
            for (const finding of report.findings) {
                if (finding.skillGroup) continue;
                for (const { block } of finding.sections) {
                    if (block.kind !== 'fix') continue;
                    const claimed = new Set<number>();
                    for (const link of Array.isArray(links) ? links : []) {
                        if (!link || typeof link !== 'object' || Array.isArray(link) || link.source !== finding.index ||
                            typeof link.finding !== 'number' || !Array.isArray(link.actions)) continue;
                        const group = targets.get(link.finding);
                        if (!group?.member) continue;
                        const indexes = link.actions.filter((i): i is number => typeof i === 'number' && Number.isSafeInteger(i) &&
                            !claimed.has(i) && block.actions[i]?.dimension === 'skill');
                        const actions = indexes.map(i => block.actions[i].text);
                        if (!actions.length || indexes.length !== link.actions.length || new Set(indexes).size !== indexes.length ||
                            actions.join('\n').trim() !== group.suggestions[0]?.guidance) continue;
                        indexes.forEach(i => claimed.add(i));
                        (block.teamSuggestions ??= []).push({ group, actions });
                    }
                    block.actions = block.actions.filter((_, i) => !claimed.has(i));
                    block.needsTeamEvidence = block.actions.some(action => action.dimension === 'skill');
                }
            }
        }
    }
    return snapshot;
}
function genericWorkbench(run: DiagnosisRun | undefined, _data: WorkbenchArtifactData, _names: ModeNames, _url: string, text: WorkbenchText, error?: string): WorkbenchSnapshot {
    const p = run!.protocol;
    const { t } = text;
    const state: WorkbenchStageState = ({ queued: 'queued', running: 'running', stopping: 'stopping', cancelled: 'cancelled', failed: 'failed', completed: 'completed' } as const)[run!.state];
    const sourceStages = p?.stages.length ? p.stages : [{ id: 'analysis', title: t('diagnosis.workbench.analysis'), state, updatedAt: run!.createdAt ?? '' }];
    const activities = (p?.events ?? []).filter(event => event.type === 'activity').map(event => ({ id: String(event.seq), stageId: event.stageId, at: Date.parse(event.at), message: event.message }));
    const stages = sourceStages.map((stage, index) => {
        const cancelled = run!.state === 'cancelled' && stage.state === 'skipped' && index === sourceStages.length - 1;
        const state: WorkbenchStageState = cancelled ? 'cancelled' : stage.state === 'running' && run!.state === 'stopping' ? 'stopping' : stage.state;
        const first = p?.events.find(event => event.stageId === stage.id);
        return { id: stage.id, title: text.label(stage.title), panelId: 'process', state,
            message: activities.findLast(event => event.stageId === stage.id)?.message ?? (cancelled ? t('diagnosis.workbench.a6cb355add') : undefined), startedAt: first ? Date.parse(first.at) : undefined };
    });
    const result = p?.result ?? (run!.state === 'completed' ? { summary: '', findings: run!.findings ?? [], report: { sections: [], payload: undefined } } : undefined);
    const report: WorkbenchReport | undefined = result ? { title: t('diagnosis.protocol.report'), listLabel: t('diagnosis.workbench.findings'),
        introduction: [...(result.summary ? [{ type: 'markdown' as const, title: t('diagnosis.workbench.summary'), content: result.summary }] : []), ...result.report.sections.map(section => ({ ...section, title: text.label(section.title), ...(section.type === 'markdown' && { content: text.label(section.content) }), ...(section.type === 'table' && { columns: section.columns.map(text.label) }) }))], additional: result.report.payload,
        findings: result.findings.map((finding, index) => ({ index, name: finding.explanation.split('\n')[0] || finding.code, category: finding.code, summary: finding.explanation.includes('\n') ? [finding.explanation.slice(finding.explanation.indexOf('\n') + 1)] : [], badges: [], more: [],
            sections: finding.evidence.length ? [{ title: t('diagnosis.workbench.evidence'), block: { kind: 'sections', sections: [{ type: 'evidence', title: '', references: [...finding.evidence] }] } }] : [] })) } : undefined;
    const failure = run!.failure ? errorMessage(new ApiRequestError(500, run!.failure)) : error;
    return { stages, activities, panels: [{ id: 'process', title: t('diagnosis.workbench.process'), kind: 'activity' }, report ? { id: 'report', title: t('diagnosis.protocol.report'), kind: 'findings', report } : { id: 'report', title: t('diagnosis.protocol.report'), kind: 'message', message: t(state === 'failed' ? 'diagnosis.workbench.a41631e4f6' : state === 'cancelled' ? 'diagnosis.workbench.3c74edf2bd' : 'diagnosis.workbench.awaitingReport') }],
        ...(failure && { failure: { stageId: stages.find(stage => stage.state === 'failed')?.id ?? stages.at(-1)!.id, message: failure } }) };
}

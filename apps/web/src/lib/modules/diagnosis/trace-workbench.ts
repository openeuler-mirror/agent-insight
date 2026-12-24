import { errorMessage, ApiRequestError } from '../../shared/errors/api-request';
import type { DiagnosisRun } from '../../api/modules/diagnosis/diagnosis';
import { structuredDiagnosisRunView } from './plugin-view';
import { diagnosisSeverities, fixDimensionLabels, isEarlyExcluded, modeLabel, modePath, publishedFindings, type Artifacts, type DevelopmentPoint, type ModeNames } from './presentation';
import type { BadgeTone, EvidenceQuote, FindingSection, ReportTimelineRow, WorkbenchFinding, WorkbenchReport, WorkbenchSnapshot, WorkbenchArtifactData } from './workbench-model';
export interface WorkbenchText {
    t(key: string): string;
    label(value: string): string;
}
const tone = (level: string): BadgeTone => level === '高' ? 'error' : level === '中' ? 'warning' : level === '低' ? 'tertiary' : 'neutral';
const roles = [['manifestation', '故障现象'], ['trigger', '触发条件'], ['direct_cause', '直接原因'], ['root_cause', '根本原因']] as const;
const severityOrder = new Map<string, number>(diagnosisSeverities.map((value, index) => [value, index]));
/** Data conversion only: every report is rendered by the shared workbench. */
export function traceDiagnosisReport(data: Artifacts, names: ModeNames, text: WorkbenchText): WorkbenchReport {
    const { t, label } = text;
    const events = data.trajectory?.events ?? [];
    const eventSteps = new Set(events.map(event => event.step_index));
    const stepById = new Map(events.map(event => [event.event_id, event.step_index]));
    const published = publishedFindings(data.output);
    const items = published.map(({ f, step }, index): WorkbenchFinding => {
        const quotes = (rows: typeof f.evidence): EvidenceQuote[] => rows.map(e => ({ quote: e.quote, explanation: e.explanation, step: stepById.get(e.event_id) }));
        const timeline = (point: DevelopmentPoint | null | undefined, title: string, category?: string): ReportTimelineRow => ({ label: title, category, note: point?.note ?? t('diagnosis.workbench.72077749f7'), step: point?.step_index, linked: point?.step_index !== undefined && eventSteps.has(point.step_index) });
        const nodes = data.validation?.developmentNodes?.[f.fm_type];
        const otherRows = (f.development.additional_points ?? []).map(point => {
            const definition = nodes && Object.hasOwn(nodes, point.kind) ? nodes[point.kind] : undefined;
            return timeline(point, definition?.label ?? (point.kind === 'progression' ? t('diagnosis.workbench.7cebc422fe') : point.kind), definition?.category);
        }).reverse();
        const more: FindingSection[] = [];
        if (otherRows.length)
            more.push({ title: t('diagnosis.workbench.c42ebd7830'), block: { kind: 'timeline', rows: otherRows, label: t('diagnosis.workbench.365bbf0a8c') } });
        if (f.impacts?.length)
            more.push({ title: t('diagnosis.workbench.c681a01a94'), block: { kind: 'impacts', items: f.impacts.map(impact => ({ risk: impact.kind === 'risk', label: t(impact.kind === 'risk' ? 'diagnosis.workbench.175c6b58d3' : 'diagnosis.workbench.af9b722a49'), summary: impact.summary, evidence: quotes(impact.evidence) })) } });
        more.push({ title: t('diagnosis.workbench.ac64bf332d'), block: { kind: 'evidence', quotes: quotes(f.evidence) } });
        const badges: WorkbenchFinding['badges'] = [{ label: t('diagnosis.workbench.16c92ce6f0') + label(f.level), tone: tone(f.level) }, { label: t('diagnosis.workbench.5d7a025a7b') + label(f.confidence), tone: 'neutral' }];
        if (f.silent)
            badges.push({ label: t('diagnosis.workbench.71fa9bfddb'), tone: 'neutral' });
        if (f.lifecycle === 'recurred')
            badges.push({ label: t('diagnosis.workbench.c579a358f8'), tone: 'warning' });
        if (f.lifecycle === 'repaired')
            badges.push({ label: t('diagnosis.workbench.50138c31ac'), tone: 'success' });
        return { index, name: f.name, category: modeLabel(f.fm_type, names), step, severity: badges[0], badges,
            summary: f.summary ?? [...new Set([f.development.manifestation.note, f.development.root_cause?.note].map(note => note?.trim()).filter((note): note is string => Boolean(note)))],
            sections: [{ title: t('diagnosis.workbench.e1cb99790a'), block: { kind: 'breadcrumbs', items: modePath(f.fm_type, names), label: t('diagnosis.workbench.328a88dbb1') } },
                { title: t('diagnosis.workbench.85fd016b57'), block: { kind: 'timeline', rows: roles.map(([kind, name]) => timeline(f.development[kind], name)), label: t('diagnosis.workbench.faaa92d408'), highlighted: true } },
                { title: t('diagnosis.workbench.da52c3d247'), block: { kind: 'fix', actions: f.fix.actions?.map(action => ({ label: fixDimensionLabels[action.dimension], text: action.action })), actionTitle: t('diagnosis.workbench.68b72fbf9d'), verificationTitle: t('diagnosis.workbench.190ac9f256'), verification: f.fix.verification } }], more };
    });
    const bySeverity = new Map(published.map((item, index) => [index, severityOrder.get(item.f.level) ?? Infinity]));
    items.sort((a, b) => bySeverity.get(a.index)! - bySeverity.get(b.index)! || (a.step ?? 0) - (b.step ?? 0));
    const skipped = data.scan?.some(candidate => !isEarlyExcluded(candidate)) === false;
    return { title: t('diagnosis.workbench.8861305b71'), listLabel: t('diagnosis.workbench.a9ca4a4000'), findings: items,
        empty: { title: t('diagnosis.workbench.9fdf664e9c'), description: t(skipped ? 'diagnosis.workbench.45f4b88a5a' : 'diagnosis.workbench.f46024888d') } };
}
export function traceDiagnosisWorkbench(input: DiagnosisRun | undefined, artifactData: WorkbenchArtifactData, names: ModeNames, url: string, text: WorkbenchText, error?: string): WorkbenchSnapshot {
    // This is the v2 format boundary; generic profiles receive arbitrary artifact shapes.
    const data = artifactData as Artifacts;
    const run = input ? structuredDiagnosisRunView(input) : undefined;
    const meta = run?.diagnosisDetails;
    const { t, label } = text;
    const findings = publishedFindings(data.output);
    const hasReviewable = data.scan?.some(candidate => !isEarlyExcluded(candidate));
    const skipped = hasReviewable === false;
    const phase = hasReviewable ? 2 : data.profile ? 1 : 0;
    const completed = [!!data.profile, !!data.scan, !!data.output && !skipped];
    const stageIds = ['portrait', 'scan', 'review'];
    const titles = ['轨迹画像', '异常分析', '根因诊断'];
    const status = meta?.status;
    const activities = (meta?.activities ?? []).map((event, index) => ({ id: String(index), stageId: stageIds[Math.min(2, !event.kind && /^(read|write|python|delegate|edit) · /.test(event.message) ? Math.min(2, event.phase + 1) : event.phase)] ?? stageIds[0], at: event.at, message: event.message }));
    const latest = activities.at(-1);
    const failure = run?.failure ? errorMessage(new ApiRequestError(500, run.failure)) : error;
    const stages: WorkbenchSnapshot['stages'] = stageIds.map((id, index) => {
        const state = index === 2 && skipped ? 'skipped' : completed[index] ? 'completed' : index !== phase ? 'pending' : status === 'done' ? 'completed' : status === 'stopped' ? 'cancelled' : status === 'failed' || !run && failure ? 'failed' : status ?? 'pending';
        const message = status === 'stopping' ? t('diagnosis.workbench.bf788a7629') : latest?.stageId === id ? latest.message : status === 'stopped' ? (meta?.startedAt === undefined ? t('diagnosis.workbench.a6cb355add') : t('diagnosis.workbench.8815b78052')) : t('diagnosis.workbench.88586d0898');
        return { id, title: label(titles[index]), panelId: id, state, message, startedAt: status === 'stopped' && meta?.startedAt === undefined ? undefined : activities.find(event => event.stageId === latest?.stageId)?.at ?? (run?.createdAt ? Date.parse(run.createdAt) : undefined), finishedAt: meta?.finishedAt };
    });
    const panels: WorkbenchSnapshot['panels'] = [{ id: 'portrait', title: label('轨迹画像'), kind: 'trace', url, events: data.trajectory?.events ?? [], trajectoryReady: !!data.trajectory, profileReady: !!data.profile },
        { id: 'scan', title: label('异常分析'), kind: 'candidates', data, status, progress: meta?.candidateProgress, findings, names }];
    if (data.output)
        panels.push({ id: 'review', title: label('根因报告'), kind: 'findings', report: traceDiagnosisReport(data, names, text) });
    else
        panels.push({ id: 'review', title: label('根因报告'), kind: 'message', message: t(status === 'done' ? 'diagnosis.workbench.bc39cd9198' : status === 'stopped' ? 'diagnosis.workbench.3c74edf2bd' : status === 'failed' ? 'diagnosis.workbench.a41631e4f6' : skipped ? 'diagnosis.workbench.3328ba41ae' : data.scan ? 'diagnosis.workbench.0f3b52576d' : 'diagnosis.workbench.8aaffcb4a8') });
    return { stages, panels, activities, ...(failure && { failure: { stageId: stageIds[phase], message: failure } }) };
}

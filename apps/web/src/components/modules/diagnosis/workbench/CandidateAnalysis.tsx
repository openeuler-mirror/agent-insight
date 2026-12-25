import { candidateKey, countFaultCategories, faultDimensionNames, dispositionLabels, earlyExclusionLevel, isEarlyExcluded, modeCategory, modeLabel, summarizeCandidates, type Artifacts, type CandidateProgress, type Finding, type ModeNames, type RunStatus, } from '@/lib/modules/diagnosis/presentation';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';
const levelStyles = {
    高: 'bg-error-subtle',
    中: 'bg-warning-subtle',
    低: 'bg-background-secondary',
    [earlyExclusionLevel]: 'bg-background-secondary',
    未分级: 'bg-background-secondary',
} as const;
const buttonClass = 'text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary';
function displayLevel(level: string): keyof typeof levelStyles {
    return level === '高' || level === '中' || level === '低' || level === earlyExclusionLevel ? level : '未分级';
}
function suspicionLabel(level: keyof typeof levelStyles) {
    return level === '未分级' ? level : level + '可疑';
}
type CandidateRow = ReturnType<typeof summarizeCandidates>[number];
function groupByCategory(rows: Iterable<CandidateRow>) {
    const groups = new Map<string, CandidateRow[]>();
    for (const row of rows) {
        const category = modeCategory(row.candidate.fm_id);
        const items = groups.get(category);
        if (items)
            items.push(row);
        else
            groups.set(category, [row]);
    }
    const order = [...faultDimensionNames, '其他'];
    return [...groups].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
}
function radialSector(angle: number, halfWidth: number, inner: number, outer: number) {
    const start = angle - halfWidth;
    const end = angle + halfWidth;
    const point = (r: number, a: number) => `${r * Math.cos(a)} ${r * Math.sin(a)}`;
    return `M ${point(inner, start)} L ${point(outer, start)} A ${outer} ${outer} 0 0 1 ${point(outer, end)} ` +
        `L ${point(inner, end)} A ${inner} ${inner} 0 0 0 ${point(inner, start)} Z`;
}
function CategoryDistribution({ modes, finalized }: {
    modes: string[];
    finalized: boolean;
}) {
    const ui = useDiagnosisText();
    const distribution = countFaultCategories(modes);
    const categories = distribution.filter(({ category }) => category !== '其他');
    const unclassified = distribution.find(({ category }) => category === '其他')?.count ?? 0;
    const scale = Math.max(1, ...categories.map(({ count }) => count));
    const heading = ui("diagnosis.workbench.aa0956381b");
    const series = finalized ? ui("diagnosis.workbench.2779a8f98d") : ui("diagnosis.workbench.04228f4d93");
    const color = finalized ? 'var(--color-error)' : 'var(--color-warning)';
    const textColor = finalized ? 'var(--tag-red-fg)' : 'var(--tag-amber-fg)';
    const innerRadius = 21;
    const outerRadius = 78;
    const angleStep = 2 * Math.PI / categories.length;
    const halfWidth = angleStep * 0.42;
    // Equal counts occupy equal areas, including when only one category is populated.
    const radius = (fraction: number) => Math.sqrt(innerRadius ** 2 + fraction * (outerRadius ** 2 - innerRadius ** 2));
    return <figure className="min-w-0">
    <figcaption className="text-center text-xs font-medium text-foreground-secondary">{ui.label(heading)}</figcaption>
    <svg viewBox="-164 -108 328 216" className="mx-auto block w-full max-w-[23rem]" role="img" aria-label={ui.label(ui("diagnosis.workbench.8e219334ec", { value0: (heading), value1: (series), value2: (categories.map(({ category, count }) => `${category} ${count} 个`).join('，')) }))}>
      {categories.map(({ category, count }, index) => {
            const angle = -Math.PI / 2 + index * angleStep;
            const x = Math.cos(angle);
            const y = Math.sin(angle);
            return <g key={category}>
          <path d={radialSector(angle, halfWidth, innerRadius, outerRadius)} className="fill-background-secondary"/>
          {count > 0 && <path d={radialSector(angle, halfWidth, innerRadius, radius(count / scale))} fill={color} fillOpacity={0.82}/>}
          <text x={(outerRadius + 13) * x} y={(outerRadius + 14) * y} dominantBaseline="central" textAnchor={x > 0.26 ? 'start' : x < -0.26 ? 'end' : 'middle'} className={count > 0 ? 'fill-foreground text-[12px]' : 'fill-foreground-secondary text-[12px]'}>
            {ui.label(category)}<tspan dx="4" fill={count > 0 ? textColor : undefined} className="font-semibold tabular-nums">{ui.label(count)}</tspan>
          </text>
        </g>;
        })}
      {[0, 1 / 3, 2 / 3, 1].map(level => <circle key={level} r={radius(level)} fill="none" stroke="var(--color-border)" strokeOpacity={level === 0 || level === 1 ? 0.75 : 0.5} strokeDasharray={level > 0 && level < 1 ? '2 3' : undefined}/>)}
    </svg>
    {unclassified > 0 && <p className="text-center text-xs text-foreground-secondary">{ui("diagnosis.workbench.a298c26e33")}{ui.label(unclassified)} {ui("diagnosis.workbench.c78b3ba27d")}</p>}
  </figure>;
}
export function CandidateAnalysis({ data, status, progress, findings, names, onStep, onFinding }: {
    data: Artifacts;
    status?: RunStatus;
    progress?: CandidateProgress[];
    findings: {
        step: number;
        f: Finding;
    }[];
    names: ModeNames;
    onStep: (step: number) => void;
    onFinding: (index: number) => void;
}) {
    const ui = useDiagnosisText();
    const finalized = data.output !== undefined;
    const initialScan = data.scan ?? data.review;
    if (!initialScan && !finalized) {
        return <p className="rounded-lg border border-card-border px-4 py-6 text-foreground-secondary">
      {ui.label(status === 'stopped' ? ui("diagnosis.workbench.4c40e62044") : status === 'failed' ? ui("diagnosis.workbench.53cd4f911a") : ui("diagnosis.workbench.f0dcfd424d"))}
    </p>;
    }
    const scan = initialScan ?? [];
    const suspects = scan.filter(candidate => !isEarlyExcluded(candidate));
    const suspectIds = new Set(suspects.map(candidateKey));
    const verifying = !finalized && suspects.length > 0 && (status === 'running' || status === 'stopping');
    const evidenceSteps = new Map(data.trajectory?.events.map(event => [event.event_id, event.step_index]));
    const rows = summarizeCandidates(scan, data.review, findings, finalized, progress);
    const counts = { pending: 0, confirmed: 0, excluded: 0 };
    const byId = new Map(rows.map(row => [row.id, row]));
    const confirmedByFinding = new Map<number, CandidateRow>();
    for (const row of rows) {
        if (suspectIds.has(row.id))
            counts[row.group]++;
        if (row.findingIndex !== undefined)
            confirmedByFinding.set(row.findingIndex, row);
    }
    if (finalized)
        findings.forEach(({ step, f }, index) => {
            if (!confirmedByFinding.has(index))
                confirmedByFinding.set(index, {
                    id: `finding-${index}`, candidate: { step_index: step, fm_id: f.fm_type, level: f.level,
                        note: f.development.manifestation.note },
                    suspicion: f.level, group: 'confirmed', findingIndex: index,
                });
        });
    const confirmedModes = findings.map(({ f }) => f.fm_type);
    const overview = finalized ? ui("diagnosis.workbench.e4df9f49af") : ui("diagnosis.workbench.8bb05defba");
    const emptyScan = initialScan !== undefined && suspects.length === 0;
    const headline = finalized && findings.length ? ui("diagnosis.workbench.fbe2e39c72", { value0: (findings.length) }) :
        emptyScan ? ui("diagnosis.workbench.6fab1ec48c") : finalized ? ui("diagnosis.workbench.a32c0a04a9") : ui("diagnosis.workbench.d55d892077", { value0: (suspectIds.size) });
    const accent = finalized && findings.length ? 'text-error' : !suspects.length || finalized ? 'text-[var(--tag-green-fg)]' : 'text-[var(--tag-amber-fg)]';
    const excluded = rows.filter(row => row.group === 'excluded');
    const sections = groupByCategory(finalized ? confirmedByFinding.values() : rows.filter(row => row.group !== 'excluded'));
    function renderCard({ id, candidate, suspicion, findingIndex, group }: CandidateRow) {
        const { disposition } = candidate;
        const related = disposition?.related_candidate_id ? byId.get(disposition.related_candidate_id) : undefined;
        const finding = findingIndex === undefined ? undefined : findings[findingIndex]?.f;
        const level = displayLevel(suspicion);
        const earlyExcluded = level === earlyExclusionLevel;
        const reviewedSeverity = finding?.level;
        const badge = levelStyles[displayLevel(reviewedSeverity ?? suspicion)];
        const reason = disposition?.reason || candidate.reason;
        return <article key={id} className="min-w-0 space-y-2 rounded-lg border border-card-border bg-card p-3.5 sm:p-4">
      <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <button type="button" className={`text-xs font-medium tabular-nums ${buttonClass}`} onClick={() => onStep(candidate.step_index)}>{ui("diagnosis.workbench.54a7e2e458")}{ui.label(candidate.step_index)}</button>
        <h5 className="min-w-0 font-semibold [overflow-wrap:anywhere]">{ui.label(modeLabel(candidate.fm_id, names))}</h5>
        {!finalized && group !== 'excluded' && <span className={`rounded-md px-2 py-0.5 text-xs ${group === 'confirmed' ? 'bg-error-subtle text-[var(--tag-red-fg)]' : 'bg-background-secondary text-foreground-secondary'}`}>
          {ui.label(group === 'confirmed' ? ui("diagnosis.workbench.d9fea67ad2") : verifying ? ui("diagnosis.workbench.07ca93228c") : ui("diagnosis.workbench.27b5842c97"))}
        </span>}
        <span className={`rounded-md px-2 py-0.5 text-xs text-foreground-secondary ${badge}`}>
          {ui.label(earlyExcluded ? earlyExclusionLevel : reviewedSeverity ? ui("diagnosis.workbench.460340e038", { value0: (reviewedSeverity) }) : ui("diagnosis.workbench.a8618e4a81", { value0: (group !== 'pending' ? '初筛 · ' : ''), value1: (suspicionLabel(level)) }))}
        </span>
        {group === 'excluded' && disposition && disposition.status !== 'excluded' && disposition.status !== 'reported' &&
                <span className="rounded-md bg-background-secondary px-2 py-0.5 text-xs">{ui.label(dispositionLabels[disposition.status])}</span>}
      </header>
      <p className="leading-relaxed text-foreground-secondary [overflow-wrap:anywhere]">{ui.label(candidate.note)}</p>
      {group === 'excluded' && <p className="text-xs leading-relaxed text-foreground-secondary [overflow-wrap:anywhere]">
        {ui.label(reason || (finalized ? ui("diagnosis.workbench.1db67a6467") : ui("diagnosis.workbench.bf19ab532f")))}
      </p>}
      {earlyExcluded && !!candidate.exclusion_evidence?.length && <ul className="space-y-1">
        {candidate.exclusion_evidence.map(({ event_id, quote }, index) => {
                    const step = evidenceSteps.get(event_id);
                    return <li key={`${event_id}:${index}`}>
            <blockquote className="whitespace-pre-wrap border-l border-border pl-2 text-xs leading-relaxed text-foreground-secondary [overflow-wrap:anywhere]">
              {ui.label(quote)}
              {step !== undefined && <button type="button" className={`ml-2 whitespace-nowrap ${buttonClass}`} onClick={() => onStep(step)}>
                {ui("diagnosis.workbench.ba01503dfb")}{ui.label(step)}
              </button>}
            </blockquote>
          </li>;
                })}
      </ul>}
      {(findingIndex !== undefined || related) && <div className="flex flex-wrap items-start gap-x-4 gap-y-1 text-xs">
        {findingIndex !== undefined && <button type="button" className={buttonClass} onClick={() => onFinding(findingIndex)}>
          {ui.label(finding?.impacts?.length ? ui("diagnosis.workbench.bb3d334e27") : ui("diagnosis.workbench.448d9cdd46"))}
        </button>}
        {related && <button type="button" className={buttonClass} onClick={() => related.findingIndex === undefined
                        ? onStep(related.candidate.step_index) : onFinding(related.findingIndex)}>{ui("diagnosis.workbench.fa91f97f21")}{ui.label(related.candidate.step_index)}</button>}
      </div>}
    </article>;
    }
    function renderSection([label, items]: readonly [
        string,
        CandidateRow[]
    ]) {
        return <section key={label} aria-label={ui.label(label)} className="space-y-2">
      <h4 className="flex items-center gap-2 text-sm font-medium">
        {ui.label(label)}<span className="text-xs tabular-nums text-foreground-secondary">{ui.label(items.length)}</span>
      </h4>
      {ui.label(items.map(renderCard))}
    </section>;
    }
    return <div className="space-y-5">
    <section aria-label={ui.label(overview)} className="@container rounded-[9px] border border-card-border bg-card p-4 sm:p-5">
      <div className="grid items-center gap-5 @min-[540px]:grid-cols-[minmax(0,1fr)_minmax(0,1.45fr)]">
        <header className="min-w-0">
          <h3 className="text-sm font-semibold">{ui.label(overview)}</h3>
          <p className={`mt-2 text-xl font-semibold tabular-nums ${accent}`}>{ui.label(headline)}</p>
          {!finalized && suspectIds.size > 0 && <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-foreground-secondary">
            <span>{ui("diagnosis.workbench.8f1194055a")}{ui.label(counts.pending)} {ui("diagnosis.workbench.f7b2a6ee68")}</span>{ui.label(' ')}
            <span>{ui("diagnosis.workbench.acba727f4e")}{ui.label(counts.confirmed)} {ui("diagnosis.workbench.f7b2a6ee68")}</span>{ui.label(' ')}
            <span>{ui("diagnosis.workbench.4c63ac03a0")}{ui.label(counts.excluded)} {ui("diagnosis.workbench.f7b2a6ee68")}</span>
          </p>}
          {finalized && confirmedModes.length > 0 && <ul aria-label={ui("diagnosis.workbench.e8c967d636")} className="mt-3 flex flex-wrap gap-1.5">
            {[...new Set(confirmedModes)].map(mode => <li key={mode} className="rounded-md border border-error-border bg-error-subtle px-2 py-1 text-xs text-error [overflow-wrap:anywhere]">
              {ui.label(modeLabel(mode, names))}
            </li>)}
          </ul>}
        </header>
        <CategoryDistribution modes={finalized ? confirmedModes : suspects.map(candidate => candidate.fm_id)} finalized={finalized}/>
      </div>
    </section>
    {!finalized && suspects.length > 0 && (status === 'stopped' || status === 'failed') &&
            <p className="text-xs text-foreground-secondary">{ui("diagnosis.workbench.a7bbe43e0e")}</p>}
    {(sections.length > 0 || excluded.length > 0) && <h3 className="font-semibold">{ui("diagnosis.workbench.b0b31f7a20")}</h3>}
    {ui.label(sections.map(renderSection))}
    {excluded.length > 0 && <details aria-label={ui("diagnosis.workbench.f2dad57836")} className="rounded-lg border border-card-border">
      <summary className="cursor-pointer rounded-lg px-3.5 py-3 text-sm font-medium">{ui("diagnosis.workbench.5600f1f8b2")}<span className="ml-1 text-xs tabular-nums text-foreground-secondary">{ui.label(excluded.length)}</span></summary>
      <div className="space-y-3 px-2.5 pb-2.5">
        {ui.label(groupByCategory(excluded).map(renderSection))}
      </div>
    </details>}
  </div>;
}

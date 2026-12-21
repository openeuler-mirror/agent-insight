import type { DatasetVersion, ExperimentEvidence } from '../../api/modules/evaluation/evaluation';
import type { ObservationSpan, TraceDetail } from '../../api/modules/observation/observation';
import { readCatalogForm } from './tool-catalog-form';

export interface ReferenceTarget {
  caseId: string;
  traceInput: string;
  evidence: ExperimentEvidence;
  hasCatalog: boolean;
}

type ReferenceSource = Pick<DatasetVersion, 'id' | 'revision' | 'digest' | 'cases'>;
type SourceCase = ReferenceSource['cases'][number];

const normalize = (input: string) => input.trim().replace(/\s+/g, ' ');

export function hasEvaluationCatalog(values: Record<string, unknown>) {
  const tools = readCatalogForm(values.available_tools);
  if (!tools.provided || tools.error || tools.tools.some(tool => !tool.name.trim())) return false;
  const raw = tools.wrapper?.availableSkills ?? values.available_skills;
  if (raw == null || raw === '') return true;
  const skills = readCatalogForm(raw);
  return skills.provided && !skills.wrapper && !skills.error && skills.tools.every(skill => !!skill.name.trim());
}

export function experimentTraceInput(detail: TraceDetail, evidence: ExperimentEvidence): string | undefined {
  if (detail.indexing || detail.traceId !== evidence.traceId || detail.revision !== evidence.revision) return undefined;
  const spans = new Map(detail.spans.map(span => [span.spanId, span]));
  let span = spans.get(evidence.spanId);
  if (!span) return undefined;
  const parents = new Set<string>();
  while (span.parentSpanId && !parents.has(span.spanId)) {
    const parent = spans.get(span.parentSpanId);
    if (!parent) break;
    parents.add(span.spanId);
    span = parent;
  }
  parents.add(span.spanId);
  const userInput = detail.spans.find(item => item.attributes.role === 'user' &&
    (item.spanId === span?.spanId || (item.parentSpanId && parents.has(item.parentSpanId))));
  const input = [span.attributes.query, span.attributes.input, span.attributes['input.value'],
    userInput?.attributes.content, userInput?.attributes.input].find(value => value != null && (typeof value !== 'string' || value.trim()));
  return typeof input === 'string' ? input : input === undefined ? '' : JSON.stringify(input);
}

export function experimentSpanOutput(span: ObservationSpan) {
  const { attributes } = span;
  const candidates = [attributes.finalResult, attributes.output, attributes['output.value'], attributes['agent_insight.framework.output'],
    attributes.role === 'assistant' || attributes.role === 'tool' ? attributes.content : undefined];
  return candidates.find(item => item != null && (typeof item !== 'string' || item.trim())) ?? candidates.find(item => item != null);
}

export function experimentTraceOutput(detail: TraceDetail, evidence: Pick<ExperimentEvidence, 'traceId' | 'revision' | 'spanId'>) {
  if (detail.indexing || detail.traceId !== evidence.traceId || detail.revision !== evidence.revision) return undefined;
  const span = detail.spans.find(item => item.spanId === evidence.spanId);
  const value = span && experimentSpanOutput(span);
  return typeof value === 'string' ? value : value === undefined ? undefined : JSON.stringify(value);
}

function findMatch(input: string, candidates: readonly { input: string; item: SourceCase }[]) {
  return candidates.find(candidate => input.includes(candidate.input))?.item;
}

export function applyDatasetReferences(targets: readonly ReferenceTarget[], source: ReferenceSource) {
  const candidates = source.cases.map(item => ({ item, input: normalize(item.input), catalog: hasEvaluationCatalog(item.values) }))
    .filter(candidate => candidate.input).sort((a, b) => b.input.length - a.input.length);
  const answers = candidates.filter(({ item }) => item.expectedOutput.trim());
  const catalogs = candidates.filter(candidate => candidate.catalog);
  const invalid = candidates.filter(({ item, catalog }) => !catalog &&
    [item.values.available_tools, item.values.available_skills].some(value => value != null && value !== ''));
  const counts = { invalidCatalogs: 0, inputs: 0, answers: 0, catalogs: 0, skipped: 0, unmatched: 0 };
  const updates = new Map<string, ExperimentEvidence>();
  for (const { caseId, traceInput, evidence, hasCatalog } of targets) {
    const input = normalize(traceInput);
    const answer = findMatch(input, answers);
    const catalog = findMatch(input, catalogs);
    const matched = findMatch(input, candidates);
    if (!matched) { counts.unmatched++; continue; }

    if (!hasCatalog && !evidence.contextSource && !catalog && findMatch(input, invalid)) counts.invalidCatalogs++;
    const next = { ...evidence };
    const canImportInput = !evidence.inputSource;
    if (canImportInput) {
      next.inputSource = { dataset: { id: source.id, revision: source.revision, digest: source.digest }, caseId: matched.id };
      counts.inputs++;
    }
    const canImportAnswer = answer && evidence.referenceOutput === undefined;
    const canImportCatalog = catalog && !hasCatalog && evidence.contextSource === undefined;
    if (canImportAnswer) {
      next.referenceOutput = answer.expectedOutput;
      counts.answers++;
    }
    if (canImportCatalog) {
      next.contextSource = { dataset: { id: source.id, revision: source.revision, digest: source.digest }, caseId: catalog.id };
      counts.catalogs++;
    }
    if (canImportInput || canImportAnswer || canImportCatalog) updates.set(caseId, next);
    if (!canImportAnswer && !canImportCatalog && (answer || catalog)) counts.skipped++;
  }
  return { updates, counts };
}

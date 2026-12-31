import type { TeamTraceProjection } from '../../observation/interfaces/observation-relationships-service';
import type { CallContext } from '../../foundation/common/context/call-context';

export type EvaluationValue =
  null | boolean | number | string | readonly EvaluationValue[] | { readonly [key: string]: EvaluationValue };
export type EvaluationEvidenceKind = 'output' | 'reference' | 'trajectory';

export interface TeamCheck {
  weight?: number;
  /** One-based reference to a preceding check in the same case. */
  when?: { check: number; passed: boolean };
  member: string;
  /** Exact agentteam.task.id of the execution, never a call ID or a fallback hint. */
  taskId?: string;
  label: string;
  skill?: string;
  tool?: string;
  /** A structured member handoff, or the final union of earlier handoffs minus exclusions. */
  validIds?: { expected: string[] } | { mergeFrom: number[]; exclude: string[] };
  /** A verbatim policy line from the executed Skill, for corroborating a failed check. */
  rule?: string;
  field?: string;
  equals?: string | boolean | number | null;
}

function isCheck(raw: unknown, index: number): raw is TeamCheck {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const check = raw as Record<string, unknown>;
  const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0 && v.length <= 160;
  const condition = check.when as TeamCheck['when'];
  const ids = (v: unknown) => Array.isArray(v) && v.length <= 100 && v.every(text) && new Set(v).size === v.length;
  if (check.validIds !== undefined) {
    const spec = check.validIds as Record<string, unknown>;
    if (!spec || typeof spec !== 'object' || check.skill !== undefined || check.field !== undefined ||
        check.equals !== undefined || (check.rule !== undefined && !text(check.rule))) return false;
    if (check.tool === 'send_message') {
      if (Object.keys(spec).length !== 1 || !ids(spec.expected)) return false;
    } else if (check.tool !== 'delivery' || Object.keys(spec).length !== 2 || !ids(spec.exclude) ||
        !Array.isArray(spec.mergeFrom) || !spec.mergeFrom.length || new Set(spec.mergeFrom).size !== spec.mergeFrom.length ||
        !spec.mergeFrom.every(n => Number.isInteger(n) && n > 0 && n <= index)) return false;
  } else if (check.rule !== undefined) return false;
  return Object.keys(check).every(k => ['member', 'taskId', 'label', 'skill', 'tool', 'field', 'equals', 'weight', 'when', 'validIds', 'rule'].includes(k)) &&
    (check.taskId === undefined || typeof check.taskId === 'string' && text(check.taskId) && check.taskId === check.taskId.trim()) &&
    (check.weight === undefined || typeof check.weight === 'number' && Number.isFinite(check.weight) &&
      check.weight >= 0.001 && check.weight <= 10000) &&
    (condition === undefined || !!condition && typeof condition === 'object' && Object.keys(condition).length === 2 &&
      Number.isInteger(condition.check) && condition.check > 0 && condition.check <= index && typeof condition.passed === 'boolean') &&
    text(check.member) && text(check.label) && (text(check.tool) && check.skill === undefined ||
      text(check.skill) && check.tool === undefined) &&
    (check.field === undefined ? check.equals === undefined : text(check.field) &&
      (check.equals === null || ['boolean', 'number', 'string'].includes(typeof check.equals)));
}

export function validateTeamChecks(trajectory: unknown): { checks?: TeamCheck[]; check?: number; reference?: number } {
  try {
    const checks = (typeof trajectory === 'string' ? JSON.parse(trajectory) : trajectory)?.teamChecks;
    if (Array.isArray(checks) && checks.length && checks.length <= 100) {
      for (const [index, item] of checks.entries()) {
        if (!isCheck(item, index)) return { check: index + 1 };
        if (item.validIds && 'mergeFrom' in item.validIds) {
          for (const reference of item.validIds.mergeFrom) {
            const source = checks[reference - 1];
            if (source.tool !== 'send_message' || !source.validIds?.expected) return { check: index + 1, reference };
          }
        }
      }
      return { checks };
    }
  } catch { /* Other reference formats remain valid for other evaluators. */ }
  return {};
}

export function teamCheckList(trajectory: unknown): TeamCheck[] | undefined {
  return validateTeamChecks(trajectory).checks;
}

export interface EvaluationAsset {
  readonly id: string;
  readonly revision: string;
  readonly digest: string;
}

export interface EvaluationEvidence {
  readonly artifact: EvaluationAsset;
  readonly traceId?: string;
}

export interface EvaluationEvidenceReader {
  readTeam?(context: CallContext, evidence: EvaluationEvidence): Promise<TeamTraceProjection | undefined>;
  read(context: CallContext, evidence: EvaluationEvidence, cursor?: string): Promise<{
    readonly items: readonly EvaluationValue[];
    readonly nextCursor?: string;
  }>;
}

export interface EvaluatorRef {
  readonly key: string;
  readonly version: string;
}

export interface EvaluatorDescriptor extends EvaluatorRef {
  readonly required: readonly EvaluationEvidenceKind[];
  readonly name?: string;
  readonly description?: string;
  readonly source?: 'custom';
}

export interface EvaluatorRunSettings extends EvaluatorRef {
  readonly timeoutSeconds?: number;
  readonly maxRetries?: number;
  readonly matching?: Readonly<Record<string, boolean | number | string>>;
}

export interface EvaluationCapability {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: EvaluationValue;
}

export interface EvaluationCaseContext {
  readonly availableTools: readonly EvaluationCapability[];
  readonly availableSkills?: readonly EvaluationCapability[];
}

export interface DatasetReferencePointCache {
  read(context: CallContext, datasetId: string, caseId: string, answer: string): Promise<readonly string[] | undefined>;
  record(context: CallContext, datasetId: string, caseId: string, answer: string, points: readonly string[]): Promise<readonly string[]>;
}

/** Skill evidence captured with a trajectory job, including the rubric used by that run. */
export interface EvaluatedSkill {
  name: string;
  version: number;
  content: string;
  actions: { id: string; content: string; weight: number; controlFlowType: string; groupId?: string;
    condition?: string; branchLabel?: string; loopCondition?: string; expectedMinCount?: number; expectedMaxCount?: number }[];
}

export interface EvaluatorInput {
  readonly source?: 'ordinary_experiment';
  readonly frozenSkills?: readonly EvaluatedSkill[];
  /** Stops the per-score deadline before optional Skill diagnostics. Cancellation still applies. */
  readonly scoringComplete?: () => void;
  readonly referenceDatasetId?: string;
  readonly caseId: string;
  /** Present when the experiment owns the retry budget. Feedback is scoped to this evaluator attempt. */
  readonly retry?: { readonly repairPrompt?: string };
  readonly taskInput?: string;
  readonly allowMissingReference?: boolean;
  readonly referencePoints?: readonly string[];
  readonly referenceTrajectory?: string;
  readonly evaluationFocus?: string;
  readonly datasetInput?: string;
  readonly output?: EvaluationValue;
  readonly reference?: EvaluationValue;
  readonly trajectory?: EvaluationEvidence;
  readonly config?: EvaluationAsset;
  readonly matching?: EvaluatorRunSettings['matching'];
  readonly caseContext?: EvaluationCaseContext;
  readonly conversation?: EvaluationValue;
  readonly skillTrigger?: { readonly expected: boolean; readonly skillName: string; readonly reason?: string;
    readonly frozenDecision?: EvaluationValue;
    readonly decision?: { readonly triggered: boolean; readonly competingSkill?: string } };
  readonly faultInjectionType?: string;
}

interface ResultFields {
  readonly caseId: string;
  readonly evaluator: EvaluatorRef;
  readonly evaluationTraceId?: string;
  readonly rawAnalysis?: Readonly<Record<string, unknown>>;
  readonly evidence?: Readonly<Record<string, unknown>>;
}

export type EvaluatorResult = ResultFields & (
  | { readonly status: 'scored'; readonly score: number; readonly minimum: number; readonly maximum: number }
  | { readonly status: 'unscored'; readonly score?: never; readonly reason: string; readonly failureCode?: string }
);

export interface Evaluator extends EvaluatorDescriptor {
  readonly usesModel?: boolean;
  readonly readsOptionalTrajectory?: boolean;
  evaluate(context: CallContext, input: EvaluatorInput, reader: EvaluationEvidenceReader): Promise<EvaluatorResult>;
}

export interface EvaluatorRegistry {
  list(): readonly EvaluatorDescriptor[];
  get(ref: EvaluatorRef): Evaluator | undefined;
}

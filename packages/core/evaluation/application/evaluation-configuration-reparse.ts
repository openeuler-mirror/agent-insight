import type { WorkspaceContext } from '../../foundation/common/context/call-context';
import type { ErrorReporter } from '../../foundation/common/errors/app-error';
import { ApplicationError } from '../../foundation/common/errors/runtime';
import type { EvaluationConfiguration, WeightedEvaluationPoint } from '../interfaces/internal/evaluation-configuration';
import { requestError } from '../validation/evaluation-request-input';
import type {
  ConfigurationReparseRepository, ConfigurationParseOptions, ParseClaim,
} from '../interfaces/internal/evaluation-configuration-reparse';

const modelRequired = () => requestError('EVALUATION_CONFIG_MODEL_REQUIRED', 'unavailable',
  'Configure an evaluation model to reparse this configuration.');
const invalidModel = () => requestError('EVALUATION_CONFIG_ROUTING_MODEL_INVALID', 'upstream-failure',
  'The evaluation model did not provide a routing intent and anchors.');

function routingSignaturePrompt(query: string) {
  return 'Extract a routing signature for Skill benchmark matching from this query: ' + JSON.stringify(query) +
    '\nReturn only JSON with intent (a concise canonical intent) and anchors (4–8 short technical phrases). ' +
    'Use the query language and keep terms and constraints that change routing. Exclude incidental scenario wording.';
}

function parseRoutingSignature(response: string) {
  const raw = response.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
  let value: unknown;
  try { value = JSON.parse(fenced?.[1] ?? raw); } catch { throw invalidModel(); }
  if (!value || typeof value !== 'object' || !('intent' in value) || typeof value.intent !== 'string' ||
    !('anchors' in value) || !Array.isArray(value.anchors)) throw invalidModel();
  const intent = value.intent.trim();
  const unique = new Map<string, string>();
  for (const item of value.anchors) {
    if (typeof item !== 'string') continue;
    const anchor = item.trim();
    const normalized = anchor.toLowerCase().replace(/[\p{P}\s]+/gu, '');
    if (normalized && !anchor.includes('\0') && anchor.length <= 256 && !unique.has(normalized)) unique.set(normalized, anchor);
  }
  const anchors = [...unique.values()].slice(0, 8);
  if (!intent || intent.includes('\0') || intent.length > 1000 || !anchors.length) throw invalidModel();
  return { intent, anchors };
}

const invalidOutcome = () => requestError('EVALUATION_CONFIG_OUTCOME_MODEL_INVALID', 'upstream-failure',
  'The evaluation model did not provide a valid standard answer and evaluation points.');

function outcomePrompt(question: string, answer: string, document: string | undefined) {
  return 'Extract outcome evaluation criteria for a Skill task. Task: ' + JSON.stringify(question) +
    '\nKnown standard answer: ' + JSON.stringify(answer) + '\nReference document: ' + JSON.stringify(document ?? '') +
    '\nReturn only JSON with standardAnswer (the known answer or its extraction from the document) and rootCauses ' +
    '(an array of objects with content and a numeric weight from 1 to 5). The points should identify verifiable requirements.';
}

function parseOutcome(raw: string, knownAnswer: string): { standardAnswer: string; rootCauses: WeightedEvaluationPoint[] } {
  const text = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  let data: unknown;
  try { data = JSON.parse(fenced?.[1] ?? text); } catch { throw invalidOutcome(); }
  if (!data || typeof data !== 'object' || !('rootCauses' in data) || !Array.isArray(data.rootCauses)) throw invalidOutcome();
  const extracted = 'standardAnswer' in data ? data.standardAnswer : undefined;
  const standardAnswer = knownAnswer || (typeof extracted === 'string' ? extracted.trim() : '');
  if (!standardAnswer || standardAnswer.length > 512 * 1024 || standardAnswer.includes('\0')) throw invalidOutcome();
  const rootCauses = data.rootCauses.slice(0, 100).map(item => {
    if (!item || typeof item !== 'object' || typeof item.content !== 'string' || !item.content.trim() ||
      item.content.length > 20_000 || item.content.includes('\0') || !Number.isFinite(item.weight) || item.weight < 1 || item.weight > 5) {
      throw invalidOutcome();
    }
    return { content: item.content.trim(), weight: item.weight };
  });
  return { standardAnswer, rootCauses };
}

// Only consume reparses accepted before the configuration API was retired.
export function createConfigurationReparseWorker(records: ConfigurationReparseRepository, reporter: ErrorReporter, options: ConfigurationParseOptions) {
  async function loadActions(context: WorkspaceContext, configuration: EvaluationConfiguration) {
    if (!options.readSkillActions) return [];
    const targets = [
      ...(configuration.skill ? [{ skill: configuration.skill, version: configuration.skillVersion ?? null }] : []),
      ...(configuration.expectedSkills ?? []),
    ];
    const unique = new Map(targets.map(item => [JSON.stringify([item.skill, item.version]), item]));
    const actions = new Set<string>();
    for (const { skill, version } of unique.values()) {
      try {
        for (const action of await options.readSkillActions(context, skill, version)) {
          if (action.trim() && !action.includes('\0') && actions.size < 1000) actions.add(action.trim());
        }
      } catch (error) {
        if (!(error instanceof ApplicationError) || error.definition.category !== 'not-found') throw error;
      }
    }
    return [...actions];
  }

  async function parse(context: WorkspaceContext, claim: ParseClaim): Promise<EvaluationConfiguration> {
    const { error: _error, ...source } = claim.configuration;
    const query = source.query?.trim();
    async function complete(prompt: string) {
      const text = await options.completeText(context, prompt);
      if (text === undefined) throw modelRequired();
      return text;
    }
    let result: EvaluationConfiguration = { ...source, parseStatus: 'completed' };
    if (source.datasetType !== 'outcome') {
      if (!query) throw requestError('EVALUATION_CONFIG_ROUTING_REQUIRED', 'invalid-input', 'Provide a query for the routing configuration.');
      const signature = parseRoutingSignature(await complete(routingSignaturePrompt(query)));
      result = { ...result, routingIntent: signature.intent, routingAnchors: signature.anchors };
    }
    if (source.datasetType !== 'routing') {
      const answer = source.standardAnswer.trim();
      if (!answer && !claim.document?.trim()) {
        throw requestError('EVALUATION_CONFIG_OUTCOME_REQUIRED', 'invalid-input', 'Provide a standard answer or a reference document.');
      }
      const outcome = parseOutcome(await complete(outcomePrompt(query || source.skill || 'Skill task', answer, claim.document)), answer);
      const actions = await loadActions(context, source);
      const keyActions = actions.length ? actions.map(content => ({ content, weight: 1 })) : source.keyActions;
      const extractedKeyActions = keyActions?.map((action, index) => ({
        ...action, id: source.id + '-' + index, controlFlowType: 'linear' as const,
      }));
      result = { ...result, ...outcome, keyActions, extractedKeyActions };
    }
    return result;
  }

  return {
    async workOnce(context: WorkspaceContext) {
      const claim = await records.claim(context, options.leaseMs);
      if (!claim) return false;
      const cancel = new AbortController();
      const signal = context.signal ? AbortSignal.any([context.signal, cancel.signal]) : cancel.signal;
      const execution = { ...context, principalId: claim.owner, requestId: claim.requestId, signal };
      let renewal: Promise<void> | undefined;
      const heartbeat = setInterval(() => {
        if (renewal || signal.aborted) return;
        renewal = records.renew(execution, claim, options.leaseMs).then(ok => {
          if (!ok) cancel.abort();
        }).catch(() => cancel.abort()).finally(() => { renewal = undefined; });
      }, Math.max(50, Math.floor(options.leaseMs / 3)));
      heartbeat.unref();
      try {
        let result: EvaluationConfiguration;
        try {
          result = await parse(execution, claim);
        } catch (error) {
          if (signal.aborted) return true;
          const reported = reporter.capture(error, { module: 'evaluation-configuration', requestId: claim.requestId });
          result = { ...claim.configuration, parseStatus: 'failed', error: reported.response };
        }
        if (!signal.aborted) await records.finish(execution, claim, result);
        return true;
      } finally {
        clearInterval(heartbeat);
        await renewal;
      }
    },
  };
}

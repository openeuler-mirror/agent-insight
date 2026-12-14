import type { CallContext } from '../../../../packages/core/foundation/common/context/call-context';
import type { ObservationSpan } from '../../../../packages/core/observation/interfaces/trace-service';
import type { BuiltinEvaluatorSearch } from '../judge';

export interface WebSearchEvidence {
  status: 'success' | 'partial_failure' | 'degraded';
  queries: string[];
  hits: { query: string; title: string; url: string; snippet: string }[];
}

export interface ResultJudgeContext {
  caseInput: string;
  actualOutput: string;
  referenceOutput: string | null;
  interactions: readonly ObservationSpan[];
  searchEvidence?: (question: string, answer: string) => Promise<WebSearchEvidence | null>;
}

function factClaims(answer: string): string[] {
  const marker = /(\d{4}\s*年|%|％|\d+(?:\.\d+)?\s*倍|根据|据统计|研究表明|报告|发表于|提出|《|》|研究|调查|诺贝尔|奖)/;
  return answer.split(/[。！？!?\n]/).map(value => value.trim())
    .filter(value => value.length >= 8 && marker.test(value))
    .sort((a, b) => b.length - a.length).slice(0, 2)
    .map(value => value.length > 120 ? value.slice(0, 120) + '…' : value);
}

export async function gatherWebSearchEvidence(
  context: CallContext, search: BuiltinEvaluatorSearch, question: string, answer: string,
): Promise<WebSearchEvidence | null> {
  const queries = factClaims(answer);
  if (!queries.length) queries.push(`${question} ${answer.slice(0, 60)}`.trim().slice(0, 180));
  const hits: WebSearchEvidence['hits'] = [];
  let failures = 0;
  for (const query of queries) {
    context.signal?.throwIfAborted();
    try {
      const items = await search(context, query);
      if (!items) return null;
      hits.push(...items.slice(0, 3).map(item => ({
        query, title: item.title.slice(0, 300), url: item.url.slice(0, 2048), snippet: item.content.slice(0, 1000),
      })));
    } catch {
      context.signal?.throwIfAborted();
      failures++;
    }
  }
  return { queries, hits, status: !hits.length ? 'degraded' : failures ? 'partial_failure' : 'success' };
}

// Scoring what the model actually says, not just what retrieval found.
import { isRelevant, type EvalCase } from "./evaluate.js";
import { bootstrapCI, type Estimate } from "./metrics.js";
import type { Chunk } from "./vectorStore.js";

// The system prompt asks the model to say it could not find the answer.
// Models phrase that a few different ways, so match the common ones.
const REFUSAL_PATTERNS = [
  /\bcould ?n[o']t find\b/i,
  /\bunable to find\b/i,
  /\b(do|does) not (contain|mention|include|provide|discuss|cover)\b/i,
  /\bdo(es)?n't (contain|mention|include|provide|discuss|cover)\b/i,
  /\bno (information|mention|details?) (about|on|of|regarding)\b/i,
  /\bnot (mentioned|covered|discussed|described) in the (provided )?(sources|documents)\b/i,
];

export function isRefusal(answer: string): boolean {
  // only look at the opening: a real answer can say "the sources do not mention X" halfway through
  const opening = answer.trim().slice(0, 300);
  return REFUSAL_PATTERNS.some((p) => p.test(opening));
}

// [1], [2][3], [1, 4] -> 1-based source ids
export function citedIds(answer: string): number[] {
  const ids = new Set<number>();
  for (const m of answer.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const n of m[1].split(",")) ids.add(Number(n.trim()));
  }
  return [...ids].sort((a, b) => a - b);
}

export interface AnswerRecord {
  id: string;
  answerable: boolean;
  gatePassed: boolean; // did the dense-score gate let it through to the model?
  answer: string; // the model's reply (asked even when the gate would block, so both layers can be scored)
  sources: Pick<Chunk, "source" | "text">[];
}

export interface AnswerMetrics {
  unanswerable: number;
  answerable: number;
  modelRefusesUnanswerable: Estimate; // model alone, gate off
  systemRefusesUnanswerable: Estimate; // gate OR model
  modelFalseRefusals: Estimate;
  systemFalseRefusals: Estimate;
  citationCorrect: Estimate; // answered + answerable: at least one cited source holds the answer
  citationCorrectWhenRetrieved: Estimate; // same, but only where retrieval did find the right passage
  answeredWithoutRightPassage: number; // answered even though no retrieved source holds the answer
  citationsOutOfRange: number;
}

const rate = (xs: boolean[]): Estimate => bootstrapCI(xs.map((x) => (x ? 1 : 0)));

export function scoreAnswers(records: AnswerRecord[], cases: EvalCase[]): AnswerMetrics {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const un = records.filter((r) => !r.answerable);
  const ans = records.filter((r) => r.answerable);

  let outOfRange = 0;
  const citationHits: boolean[] = [];
  const citedWhenRetrieved: boolean[] = [];
  let withoutPassage = 0;
  for (const r of ans) {
    if (isRefusal(r.answer)) continue;
    const ids = citedIds(r.answer);
    outOfRange += ids.filter((i) => i < 1 || i > r.sources.length).length;
    const c = byId.get(r.id)!;
    const hit = ids.some((i) => r.sources[i - 1] !== undefined && isRelevant(r.sources[i - 1], c));
    citationHits.push(hit);
    if (r.sources.some((src) => isRelevant(src, c))) citedWhenRetrieved.push(hit);
    else withoutPassage++;
  }

  return {
    unanswerable: un.length,
    answerable: ans.length,
    modelRefusesUnanswerable: rate(un.map((r) => isRefusal(r.answer))),
    systemRefusesUnanswerable: rate(un.map((r) => !r.gatePassed || isRefusal(r.answer))),
    modelFalseRefusals: rate(ans.map((r) => isRefusal(r.answer))),
    systemFalseRefusals: rate(ans.map((r) => !r.gatePassed || isRefusal(r.answer))),
    citationCorrect: rate(citationHits),
    citationCorrectWhenRetrieved: rate(citedWhenRetrieved),
    answeredWithoutRightPassage: withoutPassage,
    citationsOutOfRange: outOfRange,
  };
}

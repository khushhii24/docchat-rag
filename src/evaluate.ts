import { createHash } from "node:crypto";
// Scoring for eval.ts. No file or network access in here.
import {
  bootstrapCI,
  mean,
  METRIC_NAMES,
  pairedDifference,
  scoreRanking,
  type Estimate,
  type MetricName,
  type QuestionScores,
} from "./metrics.js";
import type { Reranker } from "./rerank.js";
import { passesRelevanceGate, type Retriever, type RetrieverName } from "./retrieval.js";
import type { Chunk } from "./vectorStore.js";

export interface EvalCase {
  id: string;
  question: string;
  type?: string; // optional label (e.g. keyword / paraphrase), used to split recall in the report
  // leave both out for an unanswerable question
  expectedSource?: string;
  mustContain?: string;
}

export const isAnswerable = (c: EvalCase) => Boolean(c.expectedSource && c.mustContain);

export interface RunSetup {
  chunkSize: number;
  chunkOverlap: number;
  retriever: RetrieverName;
  label?: string; // e.g. "hybrid-w0.7"; defaults to the retriever name
}

export const setupKey = (s: RunSetup) => `${s.label ?? s.retriever}@${s.chunkSize}/${s.chunkOverlap}`;

// Stable half/half split by question id, so settings can be tuned on "dev"
// and reported on "test" without the test questions influencing the choice.
export type Split = "dev" | "test";
export function questionSplit(id: string): Split {
  return createHash("sha256").update(id).digest()[0] % 2 === 0 ? "dev" : "test";
}

export interface QuestionResult {
  id: string;
  type?: string;
  answerable: boolean;
  retrieved: string[];
  firstRelevantRank: number | null;
  refused: boolean;
  scores?: QuestionScores;
}

export interface RunResult {
  setup: RunSetup;
  key: string;
  k: number;
  chunks: number;
  answerable: number;
  unanswerable: number;
  // passage got split across chunks, so these can never score
  unreachable: string[];
  metrics: Record<MetricName, Estimate>;
  correctRefusal: number | null;
  falseRefusal: number;
  questions: QuestionResult[];
}

const squash = (s: string) => s.replace(/\s+/g, " ").toLowerCase();

export function isRelevant(chunk: Pick<Chunk, "source" | "text">, c: EvalCase): boolean {
  return chunk.source === c.expectedSource && squash(chunk.text).includes(squash(c.mustContain ?? ""));
}

export async function evaluateRun(
  setup: RunSetup,
  chunks: Pick<Chunk, "id" | "source" | "text">[],
  retriever: Retriever,
  cases: EvalCase[],
  k: number,
  minScore: number,
  reranker?: Reranker,
): Promise<RunResult> {
  const questions: QuestionResult[] = [];
  const unreachable: string[] = [];

  for (const c of cases) {
    const found = await retriever.retrieve(c.question, reranker ? Math.max(reranker.candidates, k) : k);
    const refused = !passesRelevanceGate(found, minScore); // checked before reranking, as the app does
    const hits = reranker ? await reranker.rerank(c.question, found, k) : found;
    const answerable = isAnswerable(c);
    const result: QuestionResult = {
      id: c.id,
      type: c.type,
      answerable,
      retrieved: hits.map((h) => h.chunk.id),
      firstRelevantRank: null,
      refused,
    };
    if (answerable) {
      const totalRelevant = chunks.filter((ch) => isRelevant(ch, c)).length;
      if (totalRelevant === 0) unreachable.push(c.id);
      const relevant = hits.map((h) => isRelevant(h.chunk, c));
      const first = relevant.indexOf(true);
      result.firstRelevantRank = first >= 0 ? first + 1 : null;
      result.scores = scoreRanking(relevant, k, totalRelevant);
    }
    questions.push(result);
  }

  const scored = questions.filter((q) => q.scores);
  const unans = questions.filter((q) => !q.answerable);
  const metrics = Object.fromEntries(
    METRIC_NAMES.map((m) => [m, bootstrapCI(scored.map((q) => q.scores![m]))]),
  ) as Record<MetricName, Estimate>;

  return {
    setup,
    key: setupKey(setup),
    k,
    chunks: chunks.length,
    answerable: scored.length,
    unanswerable: unans.length,
    unreachable,
    metrics,
    correctRefusal: unans.length ? mean(unans.map((q) => (q.refused ? 1 : 0))) : null,
    falseRefusal: mean(scored.map((q) => (q.refused ? 1 : 0))),
    questions,
  };
}

export interface Comparison {
  metric: MetricName;
  diff: Estimate & { significant: boolean };
  questions: number;
}

export function compareRuns(reference: RunResult, candidate: RunResult, metric: MetricName): Comparison {
  const ref = new Map(reference.questions.filter((q) => q.scores).map((q) => [q.id, q.scores![metric]]));
  const a: number[] = [];
  const b: number[] = [];
  for (const q of candidate.questions) {
    if (q.scores && ref.has(q.id)) {
      a.push(ref.get(q.id)!);
      b.push(q.scores[metric]);
    }
  }
  return { metric, diff: pairedDifference(a, b), questions: a.length };
}

export const GATED_METRICS: MetricName[] = ["recallK", "ndcgK"];

// fail only if the whole CI of the drop is below 0
export function findRegressions(baseline: RunResult[], current: RunResult[]): string[] {
  const failures: string[] = [];
  for (const cur of current) {
    const base = baseline.find((b) => b.key === cur.key && b.k === cur.k);
    if (!base) continue;
    for (const metric of GATED_METRICS) {
      const { diff, questions } = compareRuns(base, cur, metric);
      if (diff.significant && diff.mean < 0) {
        failures.push(
          `${cur.key} ${metric}: ${fmtSigned(diff.mean)} (95% CI ${fmtSigned(diff.low)} to ${fmtSigned(diff.high)}, ${questions} questions)`,
        );
      }
    }
  }
  return failures;
}

const fmt = (x: number) => x.toFixed(3);
const fmtSigned = (x: number) => (x >= 0 ? "+" : "") + x.toFixed(3);
const fmtEst = (e: Estimate) => `${fmt(e.mean)} [${fmt(e.low)}, ${fmt(e.high)}]`;

export function renderReport(runs: RunResult[], meta: { questionsFile: string; embedModel: string; minScore: number }): string {
  const k = runs[0]?.k ?? 0;
  const lines = [
    "# Retrieval evaluation",
    "",
    `Questions: \`${meta.questionsFile}\` · embedding model: \`${meta.embedModel}\` · k = ${k} · relevance gate min score = ${meta.minScore}`,
    "",
    "Means with 95% bootstrap confidence intervals (2,000 resamples, seed 42).",
    "",
    `| Setup | Chunks | hit@1 | recall@${k} | MRR | nDCG@${k} |`,
    "|---|---:|---|---|---|---|",
    ...runs.map(
      (r) =>
        `| ${r.key} | ${r.chunks} | ${fmtEst(r.metrics.hit1)} | ${fmtEst(r.metrics.recallK)} | ${fmtEst(r.metrics.mrr)} | ${fmtEst(r.metrics.ndcgK)} |`,
    ),
    "",
    "## Refusal gate",
    "",
    "| Setup | Correct refusals (unanswerable) | False refusals (answerable) |",
    "|---|---|---|",
    ...runs.map(
      (r) =>
        `| ${r.key} | ${r.correctRefusal === null ? "n/a" : `${fmt(r.correctRefusal)} (${r.unanswerable} q)`} | ${fmt(r.falseRefusal)} (${r.answerable} q) |`,
    ),
    "",
  ];

  if (runs.some((r) => r.setup.retriever === "bm25")) {
    lines.push("BM25 alone has no fixed-scale score, so its gate only checks that some word matched.", "");
  }

  if (runs.length > 1) {
    const ref = runs[0];
    lines.push(
      `## Paired differences against ${ref.key}`,
      "",
      "Positive = better than the reference. **Bold** = the 95% interval excludes zero.",
      "",
      `| Setup | Δ recall@${k} | Δ MRR | Δ nDCG@${k} |`,
      "|---|---|---|---|",
    );
    for (const r of runs.slice(1)) {
      const cell = (m: MetricName) => {
        const { diff } = compareRuns(ref, r, m);
        const text = `${fmtSigned(diff.mean)} [${fmtSigned(diff.low)}, ${fmtSigned(diff.high)}]`;
        return diff.significant ? `**${text}**` : text;
      };
      lines.push(`| ${r.key} | ${cell("recallK")} | ${cell("mrr")} | ${cell("ndcgK")} |`);
    }
    lines.push("");
  }

  const types = [...new Set(runs[0]?.questions.filter((q) => q.answerable && q.type).map((q) => q.type!) ?? [])].sort();
  if (types.length > 1) {
    lines.push(
      `## Recall@${k} by question type`,
      "",
      `| Setup | ${types.map((t) => `${t} (n=${runs[0].questions.filter((q) => q.answerable && q.type === t).length})`).join(" | ")} |`,
      `|---|${types.map(() => "---").join("|")}|`,
      ...runs.map((r) => {
        const cells = types.map((t) => fmtEst(bootstrapCI(r.questions.filter((q) => q.scores && q.type === t).map((q) => q.scores!.recallK))));
        return `| ${r.key} | ${cells.join(" | ")} |`;
      }),
      "",
    );
  }

  const misses = runs.flatMap((r) =>
    r.questions.filter((q) => q.answerable && q.firstRelevantRank === null).map((q) => `${r.key}: ${q.id}`),
  );
  if (misses.length) lines.push("## Misses (expected passage not in the top k)", "", ...misses.map((m) => `- ${m}`), "");

  const unreachable = runs.filter((r) => r.unreachable.length);
  if (unreachable.length) {
    lines.push(
      "## Unreachable questions",
      "",
      "The expected passage was split across two chunks, so no single chunk can match. These count as misses.",
      "",
      ...unreachable.map((r) => `- ${r.key}: ${r.unreachable.join(", ")}`),
      "",
    );
  }
  return lines.join("\n");
}

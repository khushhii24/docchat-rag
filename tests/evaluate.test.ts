import { describe, expect, it } from "vitest";
import { evaluateRun, findRegressions, isRelevant, renderReport, type EvalCase, questionSplit, setupKey } from "../src/evaluate.js";
import type { Retriever } from "../src/retrieval.js";
import type { Chunk, SearchHit } from "../src/vectorStore.js";

const chunks: Chunk[] = [
  { id: "a#1", source: "a.md", text: "Employees get 24 days of paid leave.", hash: "1", embedding: [] },
  { id: "b#1", source: "b.md", text: "The Pro plan costs INR 299.", hash: "2", embedding: [] },
];

/** A scripted retriever: returns fixed chunk ids (and an optional dense score) per question. */
const scripted = (answers: Record<string, string[]>, dense = 0.9): Retriever => ({
  name: "dense",
  retrieve: async (q, k) =>
    (answers[q] ?? []).slice(0, k).map((id): SearchHit => ({ chunk: chunks.find((c) => c.id === id)!, score: dense, scores: { dense } })),
});

const cases: EvalCase[] = [
  { id: "leave", question: "leave?", expectedSource: "a.md", mustContain: "24 days" },
  { id: "price", question: "price?", expectedSource: "b.md", mustContain: "INR 299" },
  { id: "none", question: "ceo?" },
];
const setup = { chunkSize: 900, chunkOverlap: 150, retriever: "dense" as const };

describe("isRelevant", () => {
  it("needs the right file and the passage, ignoring case and whitespace", () => {
    expect(isRelevant(chunks[0], cases[0])).toBe(true);
    expect(isRelevant({ source: "a.md", text: "Employees get 24\n DAYS of leave" }, cases[0])).toBe(true);
    expect(isRelevant({ source: "b.md", text: "24 days" }, cases[0])).toBe(false);
  });
});

describe("evaluateRun", () => {
  it("scores answerable questions and checks refusals on unanswerable ones", async () => {
    const run = await evaluateRun(setup, chunks, scripted({ "leave?": ["a#1"], "price?": ["a#1", "b#1"] }), cases, 2, 0.5);
    expect(run.answerable).toBe(2);
    expect(run.unanswerable).toBe(1);
    expect(run.metrics.recallK.mean).toBe(1);
    expect(run.metrics.mrr.mean).toBe(0.75);
    expect(run.correctRefusal).toBe(1); // nothing retrieved for "ceo?"
    expect(run.falseRefusal).toBe(0);
  });

  it("records refusals of answerable questions when the dense score is low", async () => {
    const run = await evaluateRun(setup, chunks, scripted({ "leave?": ["a#1"], "price?": ["b#1"] }, 0.2), cases, 2, 0.5);
    expect(run.falseRefusal).toBe(1);
  });

  it("flags a question whose passage is in no chunk", async () => {
    const split: EvalCase[] = [{ id: "split", question: "x", expectedSource: "a.md", mustContain: "not in any chunk" }];
    const run = await evaluateRun(setup, chunks, scripted({}), split, 2, 0.5);
    expect(run.unreachable).toEqual(["split"]);
  });
});

describe("findRegressions", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q${i}`, question: `q${i}?`, expectedSource: "a.md", mustContain: "24 days" }));

  it("passes when results are unchanged and fails on a large consistent drop", async () => {
    const qs = many(30);
    const good = scripted(Object.fromEntries(qs.map((q) => [q.question, ["a#1"]])));
    const bad = scripted(Object.fromEntries(qs.map((q) => [q.question, ["b#1"]])));
    const base = await evaluateRun(setup, chunks, good, qs, 2, 0.5);
    expect(findRegressions([base], [await evaluateRun(setup, chunks, good, qs, 2, 0.5)])).toEqual([]);
    expect(findRegressions([base], [await evaluateRun(setup, chunks, bad, qs, 2, 0.5)])).toHaveLength(2);
  });

  it("does not fail on a one-question wobble", async () => {
    const qs = many(30);
    const good = scripted(Object.fromEntries(qs.map((q) => [q.question, ["a#1"]])));
    const wobble = scripted(Object.fromEntries(qs.map((q, i) => [q.question, i === 0 ? ["b#1"] : ["a#1"]])));
    const base = await evaluateRun(setup, chunks, good, qs, 2, 0.5);
    expect(findRegressions([base], [await evaluateRun(setup, chunks, wobble, qs, 2, 0.5)])).toEqual([]);
  });
});

describe("renderReport", () => {
  it("splits recall by question type when types are given", async () => {
    const typed: EvalCase[] = [
      { id: "k", type: "keyword", question: "leave?", expectedSource: "a.md", mustContain: "24 days" },
      { id: "p", type: "paraphrase", question: "price?", expectedSource: "b.md", mustContain: "INR 299" },
    ];
    const run = await evaluateRun(setup, chunks, scripted({ "leave?": ["a#1"] }), typed, 2, 0.5);
    const md = renderReport([run], { questionsFile: "q.json", embedModel: "fake", minScore: 0.5 });
    expect(md).toContain("| Setup | keyword (n=1) | paraphrase (n=1) |");
    expect(md).toContain("| dense@900/150 | 1.000 [1.000, 1.000] | 0.000 [0.000, 0.000] |");
  });

  it("includes the leaderboard and refusal table", async () => {
    const run = await evaluateRun(setup, chunks, scripted({ "leave?": ["a#1"] }), cases, 2, 0.5);
    const md = renderReport([run], { questionsFile: "q.json", embedModel: "fake", minScore: 0.5 });
    expect(md).toContain("| dense@900/150 | 2 |");
    expect(md).toContain("## Refusal gate");
    expect(md).toContain("dense@900/150: price");
  });
});

describe("questionSplit", () => {
  it("always puts the same id in the same half", () => {
    expect(questionSplit("dpr-batch-size")).toBe(questionSplit("dpr-batch-size"));
  });

  it("splits a set of ids roughly in half", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `q-${i}`);
    const dev = ids.filter((id) => questionSplit(id) === "dev").length;
    expect(dev).toBeGreaterThan(70);
    expect(dev).toBeLessThan(130);
  });
});

describe("setupKey", () => {
  it("uses the label when there is one", () => {
    expect(setupKey({ chunkSize: 1500, chunkOverlap: 200, retriever: "hybrid", label: "hybrid-w0.7" })).toBe("hybrid-w0.7@1500/200");
    expect(setupKey({ chunkSize: 900, chunkOverlap: 150, retriever: "dense" })).toBe("dense@900/150");
  });
});

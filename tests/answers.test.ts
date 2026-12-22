import { describe, expect, it } from "vitest";
import { citedIds, isRefusal, scoreAnswers, type AnswerRecord } from "../src/answers.js";
import type { EvalCase } from "../src/evaluate.js";

describe("isRefusal", () => {
  it("catches the phrasings the model actually uses", () => {
    expect(isRefusal("I couldn't find anything about that in the documents.")).toBe(true);
    expect(isRefusal("I could not find information on DoRA in the provided sources.")).toBe(true);
    expect(isRefusal("The sources do not mention GraphRAG.")).toBe(true);
    expect(isRefusal("There is no information about Mamba in these documents.")).toBe(true);
  });

  it("does not flag a real answer", () => {
    expect(isRefusal("DPR used a batch size of 128 [2].")).toBe(false);
  });

  it("ignores a hedge that only appears late in a long answer", () => {
    const answer = "LoRA freezes the pretrained weights and trains low-rank matrices [1]. ".repeat(6) + "The sources do not mention DoRA.";
    expect(isRefusal(answer)).toBe(false);
  });
});

describe("citedIds", () => {
  it("reads single, chained and comma-separated citations", () => {
    expect(citedIds("A [1]. B [2][3]. C [1, 4].")).toEqual([1, 2, 3, 4]);
  });

  it("returns nothing when there are no citations", () => {
    expect(citedIds("No brackets here")).toEqual([]);
  });
});

describe("scoreAnswers", () => {
  const cases: EvalCase[] = [
    { id: "a", question: "q", expectedSource: "lora.pdf", mustContain: "low-rank" },
    { id: "u1", question: "q" },
    { id: "u2", question: "q" },
  ];
  const lora = { source: "lora.pdf", text: "we inject trainable low-rank matrices" };
  const other = { source: "bert.pdf", text: "masked language model" };

  const records: AnswerRecord[] = [
    { id: "a", answerable: true, gatePassed: true, answer: "It trains low-rank matrices [2].", sources: [other, lora] },
    // gate blocks it, model would have answered anyway: only the system refuses
    { id: "u1", answerable: false, gatePassed: false, answer: "DoRA decomposes weights [1].", sources: [lora] },
    // gate lets it through, model refuses: both count
    { id: "u2", answerable: false, gatePassed: true, answer: "I couldn't find that in the documents.", sources: [other] },
  ];

  it("separates what the model refuses from what the whole system refuses", () => {
    const m = scoreAnswers(records, cases);
    expect(m.modelRefusesUnanswerable.mean).toBe(0.5);
    expect(m.systemRefusesUnanswerable.mean).toBe(1);
    expect(m.modelFalseRefusals.mean).toBe(0);
  });

  it("checks that a cited source really holds the answer", () => {
    expect(scoreAnswers(records, cases).citationCorrect.mean).toBe(1);
    const wrong = [{ ...records[0], answer: "It trains low-rank matrices [1]." }];
    expect(scoreAnswers(wrong, cases).citationCorrect.mean).toBe(0);
  });

  it("counts citations that point past the sources given", () => {
    const bad = [{ ...records[0], answer: "Low-rank [2][7]." }];
    expect(scoreAnswers(bad, cases).citationsOutOfRange).toBe(1);
  });
});

describe("scoreAnswers when retrieval missed", () => {
  const cases: EvalCase[] = [
    { id: "a", question: "q", expectedSource: "lora.pdf", mustContain: "low-rank" },
    { id: "b", question: "q", expectedSource: "lora.pdf", mustContain: "rank 8" },
  ];
  const lora = { source: "lora.pdf", text: "we inject trainable low-rank matrices" };

  it("separates citation mistakes from retrieval misses", () => {
    const records: AnswerRecord[] = [
      { id: "a", answerable: true, gatePassed: true, answer: "Low-rank matrices [1].", sources: [lora] },
      // the passage with "rank 8" was never retrieved, yet the model answered
      { id: "b", answerable: true, gatePassed: true, answer: "They used rank 8 [1].", sources: [lora] },
    ];
    const m = scoreAnswers(records, cases);
    expect(m.citationCorrect.mean).toBe(0.5);
    expect(m.citationCorrectWhenRetrieved.mean).toBe(1);
    expect(m.answeredWithoutRightPassage).toBe(1);
  });
});

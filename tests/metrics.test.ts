import { describe, expect, it } from "vitest";
import { bootstrapCI, pairedDifference, scoreRanking, seededRandom } from "../src/metrics.js";

describe("scoreRanking", () => {
  it("scores a perfect first result", () => {
    expect(scoreRanking([true, false, false], 3, 1)).toEqual({ hit1: 1, recallK: 1, mrr: 1, ndcgK: 1 });
  });

  it("scores a relevant result at rank 2", () => {
    const s = scoreRanking([false, true, false], 3, 1);
    expect(s.hit1).toBe(0);
    expect(s.recallK).toBe(1);
    expect(s.mrr).toBe(0.5);
    expect(s.ndcgK).toBeCloseTo(1 / Math.log2(3));
  });

  it("scores a miss as zero everywhere", () => {
    expect(scoreRanking([false, false], 2, 1)).toEqual({ hit1: 0, recallK: 0, mrr: 0, ndcgK: 0 });
  });

  it("ignores results beyond k", () => {
    expect(scoreRanking([false, false, true], 2, 1).recallK).toBe(0);
  });

  it("normalises nDCG by the ideal ordering when several chunks are relevant", () => {
    expect(scoreRanking([true, true], 2, 2).ndcgK).toBeCloseTo(1);
    expect(scoreRanking([false, true], 2, 2).ndcgK).toBeLessThan(1);
  });
});

describe("bootstrapCI", () => {
  it("is reproducible with the same seed", () => {
    const xs = [1, 0, 1, 1, 0, 1, 0, 1];
    expect(bootstrapCI(xs)).toEqual(bootstrapCI(xs));
  });

  it("brackets the mean", () => {
    const e = bootstrapCI([1, 0, 1, 1, 0, 1, 0, 1, 1, 1]);
    expect(e.mean).toBeCloseTo(0.7);
    expect(e.low).toBeLessThanOrEqual(e.mean);
    expect(e.high).toBeGreaterThanOrEqual(e.mean);
  });

  it("has zero width when every value is the same", () => {
    expect(bootstrapCI([1, 1, 1])).toEqual({ mean: 1, low: 1, high: 1 });
  });
});

describe("pairedDifference", () => {
  it("flags a consistent improvement as significant", () => {
    const a = Array(30).fill(0);
    const b = Array(30).fill(1);
    expect(pairedDifference(a, b).significant).toBe(true);
  });

  it("does not flag a one-question change in 30 as significant", () => {
    const a = Array(30).fill(1);
    const b = [...Array(29).fill(1), 0];
    const d = pairedDifference(a, b);
    expect(d.mean).toBeLessThan(0);
    expect(d.significant).toBe(false);
  });

  it("rejects unequal lengths", () => {
    expect(() => pairedDifference([1], [1, 0])).toThrow();
  });
});

describe("seededRandom", () => {
  it("returns values in [0, 1)", () => {
    const r = seededRandom(1);
    for (let i = 0; i < 1000; i++) {
      const x = r();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});

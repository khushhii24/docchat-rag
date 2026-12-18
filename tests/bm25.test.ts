import { describe, expect, it } from "vitest";
import { Bm25Index, stem, tokenize } from "../src/bm25.js";

describe("tokenize", () => {
  it("lowercases, splits on punctuation and drops stopwords", () => {
    expect(tokenize("How many PAID-leave days, in 2026?")).toEqual(["many", "paid", "leave", "day", "2026"]);
  });

  it("keeps non-English letters", () => {
    expect(tokenize("Café Zürich")).toEqual(["café", "zürich"]);
  });
});

describe("stem", () => {
  it("strips simple plurals but not double s", () => {
    expect(stem("days")).toBe("day");
    expect(stem("policies")).toBe("policy");
    expect(stem("class")).toBe("class");
  });
});

describe("Bm25Index", () => {
  const docs = [
    "Employees get 24 days of paid leave each year.",
    "The Pro plan costs INR 299 per user per month.",
    "Leave leave leave leave leave leave leave leave.",
  ];
  const index = new Bm25Index(docs);

  it("scores documents containing the query terms above those that do not", () => {
    const s = index.scores("pro plan price");
    expect(s[1]).toBeGreaterThan(0);
    expect(s[0]).toBe(0);
  });

  it("gives rarer terms a higher idf", () => {
    expect(index.idf("299")).toBeGreaterThan(index.idf("leave"));
  });

  it("saturates repeated terms instead of counting them linearly", () => {
    const one = new Bm25Index(["leave policy text here", "leave leave leave leave policy text here"]).scores("leave");
    expect(one[1]).toBeGreaterThan(one[0]);
    expect(one[1]).toBeLessThan(one[0] * 4);
  });

  it("returns zeros for a query with no known terms", () => {
    expect(index.scores("quantum chromodynamics")).toEqual([0, 0, 0]);
  });
});

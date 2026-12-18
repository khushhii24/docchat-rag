import { describe, expect, it } from "vitest";
import type { Embedder } from "../src/gemini.js";
import { Bm25Retriever, DenseRetriever, HybridRetriever, passesRelevanceGate } from "../src/retrieval.js";
import { normalize, VectorStore, type Chunk } from "../src/vectorStore.js";

// Bag-of-concepts fake embedder: "holiday" and "vacation" share a dimension, so dense
// retrieval can match a paraphrase that keyword search cannot.
const CONCEPTS = [["leave", "vacation", "holiday"], ["price", "cost", "plan"], ["laptop"], ["sku"]];
const fakeEmbed = (text: string) =>
  normalize(CONCEPTS.map((words) => (words.some((w) => text.toLowerCase().includes(w)) ? 1 : 0)));
const embedder: Embedder = {
  model: "fake",
  embedDocuments: async (t) => t.map(fakeEmbed),
  embedQuery: async (t) => fakeEmbed(t),
};

const mk = (id: string, text: string): Chunk => ({ id, source: `${id}.md`, text, hash: id, embedding: fakeEmbed(text) });
const store = new VectorStore([
  mk("leave", "Employees get 24 days of paid leave."),
  mk("pricing", "The Pro plan costs INR 299."),
  mk("sku", "Replacement part code BX-4471 ships in two days."),
]);

describe("retrievers", () => {
  it("dense matches a paraphrase", async () => {
    const hits = await new DenseRetriever(store, embedder).retrieve("how much holiday?", 1);
    expect(hits[0].chunk.id).toBe("leave");
    expect(hits[0].scores?.dense).toBeGreaterThan(0);
  });

  it("bm25 matches an exact code that the embedder knows nothing about", async () => {
    const hits = await new Bm25Retriever(store).retrieve("BX-4471", 1);
    expect(hits[0].chunk.id).toBe("sku");
  });

  it("bm25 returns nothing when no word matches", async () => {
    expect(await new Bm25Retriever(store).retrieve("zebra", 3)).toEqual([]);
  });

  it("hybrid finds both kinds of match and keeps both component scores", async () => {
    const hybrid = new HybridRetriever(store, embedder);
    expect((await hybrid.retrieve("how much holiday?", 1))[0].chunk.id).toBe("leave");
    const code = await hybrid.retrieve("BX-4471", 1);
    expect(code[0].chunk.id).toBe("sku");
    expect(code[0].scores).toHaveProperty("dense");
    expect(code[0].scores).toHaveProperty("bm25");
  });

  it("hybrid ranks a chunk found by both lists above one found by a single list", async () => {
    const hits = await new HybridRetriever(store, embedder).retrieve("plan price", 3);
    expect(hits[0].chunk.id).toBe("pricing");
  });
});

describe("passesRelevanceGate", () => {
  const hit = (dense?: number) => ({ chunk: store.chunks[0], score: 1, scores: dense === undefined ? { bm25: 3 } : { dense } });

  it("refuses when nothing was retrieved", () => {
    expect(passesRelevanceGate([], 0.5)).toBe(false);
  });

  it("uses the best dense score when there is one", () => {
    expect(passesRelevanceGate([hit(0.3), hit(0.6)], 0.5)).toBe(true);
    expect(passesRelevanceGate([hit(0.3), hit(0.4)], 0.5)).toBe(false);
  });

  it("accepts any keyword match when there are no dense scores", () => {
    expect(passesRelevanceGate([hit()], 0.5)).toBe(true);
  });
});

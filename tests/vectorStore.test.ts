import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dot, normalize, VectorStore, type Chunk } from "../src/vectorStore.js";

const chunk = (id: string, embedding: number[]): Chunk => ({
  id, source: `${id}.md`, text: `text of ${id}`, hash: id, embedding: normalize(embedding),
});

describe("vector math", () => {
  it("normalizes to unit length", () => {
    const v = normalize([3, 4]);
    expect(v[0]).toBeCloseTo(0.6);
    expect(v[1]).toBeCloseTo(0.8);
  });

  it("leaves a zero vector unchanged", () => {
    expect(normalize([0, 0])).toEqual([0, 0]);
  });

  it("throws on mismatched dimensions", () => {
    expect(() => dot([1, 2], [1, 2, 3])).toThrow(/mismatch/);
  });
});

describe("VectorStore", () => {
  const store = new VectorStore(
    [chunk("north", [0, 1]), chunk("east", [1, 0]), chunk("northeast", [1, 1])],
    "test-model",
  );

  it("ranks results by cosine similarity", () => {
    const hits = store.search([0.1, 1], 3);
    expect(hits.map((h) => h.chunk.id)).toEqual(["north", "northeast", "east"]);
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
  });

  it("returns at most k results", () => {
    expect(store.search([1, 1], 2)).toHaveLength(2);
  });

  it("drops results below the minimum score", () => {
    const hits = store.search([0, 1], 3, 0.5);
    expect(hits.map((h) => h.chunk.id)).toEqual(["north", "northeast"]);
  });

  it("saves and loads the index", async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "docchat-")), "nested", "index.json");
    await store.save(file);
    const loaded = await VectorStore.load(file);
    expect(loaded.size).toBe(3);
    expect(loaded.embedModel).toBe("test-model");
    expect(loaded.search([1, 0], 1)[0].chunk.id).toBe("east");
  });

  it("loads an empty store when the file does not exist", async () => {
    const loaded = await VectorStore.load(path.join(tmpdir(), "does-not-exist-docchat.json"));
    expect(loaded.size).toBe(0);
  });
});

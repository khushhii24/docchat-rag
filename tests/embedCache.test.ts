import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CachedEmbedder } from "../src/embedCache.js";
import type { Embedder } from "../src/gemini.js";

// fails after `limit` texts, like a daily API quota
function quotaEmbedder(limit: number) {
  let used = 0;
  const e: Embedder & { calls: number } = {
    model: "fake",
    calls: 0,
    async embedDocuments(texts) {
      e.calls += texts.length;
      if (used + texts.length > limit) throw Object.assign(new Error("quota"), { status: 429 });
      used += texts.length;
      return texts.map((t) => [t.length, 1]);
    },
    async embedQuery(text) {
      return [text.length, 0];
    },
  };
  return e;
}

const texts = (n: number) => Array.from({ length: n }, (_, i) => `chunk ${i}`);

describe("CachedEmbedder", () => {
  it("reuses cached vectors instead of calling the API again", async () => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), "cache-")), "c.json");
    const inner = quotaEmbedder(1000);
    const cache = await CachedEmbedder.open(inner, file);
    await cache.embedDocuments(texts(3));
    await cache.embedDocuments(texts(3));
    expect(inner.calls).toBe(3);
    expect(cache.hits).toBe(3);
  });

  it("keeps progress on disk when the quota runs out partway", async () => {
    const file = path.join(await mkdtemp(path.join(tmpdir(), "cache-")), "c.json");
    const cache = await CachedEmbedder.open(quotaEmbedder(450), file);
    await expect(cache.embedDocuments(texts(700))).rejects.toThrow("quota");

    const saved = JSON.parse(await readFile(file, "utf8"));
    expect(Object.keys(saved)).toHaveLength(400); // two full groups of 200

    // next day: only the rest is sent
    const tomorrow = quotaEmbedder(1000);
    const resumed = await CachedEmbedder.open(tomorrow, file);
    await resumed.embedDocuments(texts(700));
    expect(tomorrow.calls).toBe(300);
  });
});

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CachedChat } from "../src/chatCache.js";
import type { ChatModel } from "../src/gemini.js";
import { RagPipeline, type RagEvent } from "../src/rag.js";
import { buildRerankPrompt, parseRanking, Reranker } from "../src/rerank.js";
import type { SearchHit } from "../src/vectorStore.js";

const hit = (id: string, score = 0.8): SearchHit => ({
  chunk: { id, source: `${id}.md`, text: `text of ${id}`, hash: id, embedding: [] },
  score,
  scores: { dense: score },
});
const hits = ["a", "b", "c", "d", "e"].map((id) => hit(id));
const ids = (list: SearchHit[]) => list.map((h) => h.chunk.id);
const says = (reply: string): ChatModel => ({
  async *stream() {
    yield reply;
  },
});

describe("parseRanking", () => {
  it("reads the numbers in order", () => expect(parseRanking("3, 1, 5", 5)).toEqual([2, 0, 4]));
  it("skips repeats and passages that don't exist", () => expect(parseRanking("9, 2, 2, 0, 1", 5)).toEqual([1, 0]));
  it("returns nothing for a reply without numbers", () => expect(parseRanking("none of them", 5)).toEqual([]));
});

describe("Reranker", () => {
  it("puts the model's choices first", async () => {
    expect(ids(await new Reranker(says("4, 2")).rerank("q", hits, 2))).toEqual(["d", "b"]);
  });

  it("fills up in search order when the model picks too few", async () => {
    expect(ids(await new Reranker(says("5")).rerank("q", hits, 3))).toEqual(["e", "a", "b"]);
  });

  it("keeps the search order when the model fails or is too slow", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken: ChatModel = {
      async *stream() {
        throw new Error("quota");
      },
    };
    const slow: ChatModel = {
      async *stream() {
        await new Promise((r) => setTimeout(r, 200));
        yield "5";
      },
    };
    expect(ids(await new Reranker(broken).rerank("q", hits, 2))).toEqual(["a", "b"]);
    expect(ids(await new Reranker(slow, 20, 10).rerank("q", hits, 2))).toEqual(["a", "b"]);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("numbers the passages from 1", () => {
    expect(buildRerankPrompt("why?", hits, 2)).toContain('<passage id="1" file="a.md">\ntext of a');
  });
});

describe("RagPipeline with a reranker", () => {
  const pipeline = (llm: ChatModel, found: SearchHit[], asked: number[] = []) =>
    new RagPipeline(
      {
        retrieve: async (_q, k) => {
          asked.push(k);
          return found.slice(0, k);
        },
      },
      says("answer"),
      { topK: 2, minScore: 0.5, reranker: new Reranker(llm, 5) },
    );

  it("searches wider, then keeps the best topK", async () => {
    const asked: number[] = [];
    const events: RagEvent[] = [];
    for await (const e of pipeline(says("5, 3"), hits, asked).answer("q")) events.push(e);
    expect(asked).toEqual([5]);
    expect(events[0]).toMatchObject({ type: "sources", sources: [{ source: "e.md" }, { source: "c.md" }] });
  });

  it("doesn't call the reranker when nothing is relevant", async () => {
    const stream = vi.fn(says("1").stream);
    expect(await pipeline({ stream }, [hit("a", 0.2), hit("b", 0.1)]).retrieve("q")).toEqual([]);
    expect(stream).not.toHaveBeenCalled();
  });

  it("tells the reranker about the previous question", async () => {
    let prompt = "";
    const llm: ChatModel = {
      async *stream(_s, p) {
        prompt = p;
        yield "1";
      },
    };
    await pipeline(llm, hits).retrieve("what about interns?", [{ role: "user", content: "How much leave?" }]);
    expect(prompt).toContain("what about interns?");
    expect(prompt).toContain("How much leave?");
  });
});

describe("CachedChat", () => {
  it("asks the model once and remembers the reply on disk", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "chat-cache-"));
    const file = path.join(dir, "cache.json");
    const read = async (c: ChatModel) => {
      let s = "";
      for await (const t of c.stream("sys", "user")) s += t;
      return s;
    };
    const first = await CachedChat.open(says("hello"), file, "m");
    expect(await read(first)).toBe("hello");
    await first.save();
    const second = await CachedChat.open(says("other"), file, "m");
    expect(await read(second)).toBe("hello");
    expect(second.calls).toBe(0);
    await rm(dir, { recursive: true });
  });
});

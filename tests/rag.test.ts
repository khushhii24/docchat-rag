import { describe, expect, it } from "vitest";
import type { ChatModel, Embedder } from "../src/gemini.js";
import { DenseRetriever } from "../src/retrieval.js";
import { buildPrompt, NO_ANSWER, RagPipeline, type RagEvent } from "../src/rag.js";
import { normalize, VectorStore, type Chunk } from "../src/vectorStore.js";

// A tiny fake embedder: one dimension per vocabulary word (bag of words).
const VOCAB = ["leave", "days", "pricing", "plan", "laptop", "refund"];
const fakeEmbed = (text: string) =>
  normalize(VOCAB.map((w) => (text.toLowerCase().includes(w) ? 1 : 0)));

const embedder: Embedder = {
  model: "fake",
  embedDocuments: async (texts) => texts.map(fakeEmbed),
  embedQuery: async (text) => fakeEmbed(text),
};

class FakeLLM implements ChatModel {
  calls: { system: string; prompt: string }[] = [];
  async *stream(system: string, prompt: string) {
    this.calls.push({ system, prompt });
    yield "Employees get 24 days ";
    yield "of leave [1].";
  }
}

const mk = (id: string, text: string, page?: number): Chunk => ({
  id, source: `${id}.md`, page, text, hash: id, embedding: fakeEmbed(text),
});

const store = new VectorStore([
  mk("handbook", "Employees get 24 leave days per year.", 3),
  mk("pricing", "The Pro plan pricing is INR 299."),
  mk("it", "Every employee gets a laptop."),
]);

async function collect(gen: AsyncGenerator<RagEvent>) {
  const events: RagEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

describe("RagPipeline", () => {
  it("retrieves the most relevant chunk first", async () => {
    const rag = new RagPipeline(new DenseRetriever(store, embedder), new FakeLLM(), { topK: 2, minScore: 0.1 });
    const hits = await rag.retrieve("How many leave days do I get?");
    expect(hits[0].chunk.id).toBe("handbook");
  });

  it("emits sources first, then streamed tokens, then done", async () => {
    const llm = new FakeLLM();
    const rag = new RagPipeline(new DenseRetriever(store, embedder), llm, { topK: 2, minScore: 0.1 });
    const events = await collect(rag.answer("How many leave days?"));

    expect(events[0].type).toBe("sources");
    expect(events.at(-1)).toEqual({ type: "done" });
    const text = events.flatMap((e) => (e.type === "token" ? [e.text] : [])).join("");
    expect(text).toBe("Employees get 24 days of leave [1].");
    expect(llm.calls).toHaveLength(1);
  });

  it("does not call the LLM when nothing relevant is found", async () => {
    const llm = new FakeLLM();
    const rag = new RagPipeline(new DenseRetriever(store, embedder), llm, { topK: 2, minScore: 0.5 });
    const events = await collect(rag.answer("What is the capital of France?"));

    expect(llm.calls).toHaveLength(0);
    expect(events).toContainEqual({ type: "token", text: NO_ANSWER });
    expect(events[0]).toEqual({ type: "sources", sources: [] });
  });

  it("uses the previous question to resolve follow-ups", async () => {
    const rag = new RagPipeline(new DenseRetriever(store, embedder), new FakeLLM(), { topK: 1, minScore: 0.1 });
    const hits = await rag.retrieve("and for refunds?", [{ role: "user", content: "Tell me about the pricing plan" }]);
    expect(hits[0].chunk.id).toBe("pricing");
  });

  it("finds a new topic even after a question about something else", async () => {
    const crowded = new VectorStore([
      mk("a", "leave days"), mk("b", "leave days"), mk("c", "leave days"), mk("pricing", "The Pro plan"),
    ]);
    const rag = new RagPipeline(new DenseRetriever(crowded, embedder), new FakeLLM(), { topK: 2, minScore: 0.1 });
    const hits = await rag.retrieve("What does the Pro plan include?", [{ role: "user", content: "How many leave days?" }]);
    expect(hits).toHaveLength(2);
    expect(hits.map((h) => h.chunk.id)).toContain("pricing");
  });
});

describe("buildPrompt", () => {
  it("numbers sources and labels pages", () => {
    const hits = store.search(fakeEmbed("leave days"), 1);
    const prompt = buildPrompt("How many leave days?", hits);
    expect(prompt).toContain('<source id="1" file="handbook.md, page 3">');
    expect(prompt).toContain("Question: How many leave days?");
  });

  it("includes the conversation history", () => {
    const prompt = buildPrompt("And interns?", [], [
      { role: "user", content: "How much leave?" },
      { role: "assistant", content: "24 days [1]." },
    ]);
    expect(prompt).toContain("User: How much leave?");
    expect(prompt).toContain("Assistant: 24 days [1].");
  });
});

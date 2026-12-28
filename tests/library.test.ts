import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Embedder } from "../src/gemini.js";
import { DocumentLibrary } from "../src/library.js";
import { DenseRetriever } from "../src/retrieval.js";
import { normalize, VectorStore } from "../src/vectorStore.js";

const VOCAB = ["leave", "rent", "laptop"];
const vector = (text: string) => normalize(VOCAB.map((w) => (text.toLowerCase().includes(w) ? 1 : 0.01)));
const makeEmbedder = (model = "fake"): Embedder => ({
  model,
  embedDocuments: vi.fn(async (texts: string[]) => texts.map(vector)),
  embedQuery: async (text) => vector(text),
});
const tempFile = () => path.join(mkdtempSync(path.join(tmpdir(), "docchat-")), "uploads.json");
const bytes = (text: string) => new TextEncoder().encode(text);

function open(file = tempFile(), embedder = makeEmbedder()) {
  const samples = new VectorStore([{ id: "s", source: "sample.md", text: "24 days of leave", hash: "s", embedding: vector("leave") }], "fake");
  return new DocumentLibrary(samples, [{ source: "sample.md", text: "24 days of leave" }], embedder, {
    file, chunkSize: 900, chunkOverlap: 150, createRetriever: (s) => new DenseRetriever(s, embedder),
  });
}
const best = async (library: DocumentLibrary, q: string) => (await library.retrieve(q, 1))[0].chunk.source;

describe("DocumentLibrary", () => {
  it("makes an added file searchable next to the samples", async () => {
    const library = open();
    await library.add("flat.txt", bytes("The rent is due on the 5th."));
    expect(await best(library, "When is rent due?")).toBe("flat.txt");
    expect(await best(library, "How much leave?")).toBe("sample.md");
    expect(library.list().map((d) => [d.source, d.added])).toEqual([["flat.txt", true], ["sample.md", false]]);
  });

  it("searches only the chosen documents", async () => {
    const library = open();
    await library.add("flat.txt", bytes("The rent is due on the 5th."));
    const from = async (only: string[]) => (await library.retrieve("How much leave?", 5, only)).map((h) => h.chunk.source);
    expect(await from(["flat.txt"])).toEqual(["flat.txt"]);
    expect(await from(["flat.txt", "sample.md"])).toEqual(["sample.md", "flat.txt"]);
    expect(await from(["gone.txt"])).toEqual([]);
  });

  it("keeps added files after a restart without embedding them again", async () => {
    const file = tempFile();
    await open(file).add("flat.txt", bytes("The rent is due on the 5th."));
    const embedder = makeEmbedder();
    const again = open(file, embedder);
    await again.load();
    expect(await best(again, "rent")).toBe("flat.txt");
    expect(embedder.embedDocuments).not.toHaveBeenCalled();
  });

  it("embeds added files again when the embedding model changes", async () => {
    const file = tempFile();
    await open(file).add("flat.txt", bytes("The rent is due on the 5th."));
    const embedder = makeEmbedder("newer");
    await open(file, embedder).load();
    expect(embedder.embedDocuments).toHaveBeenCalledOnce();
  });

  it("keeps every file when many are added at once", async () => {
    const file = tempFile();
    const library = open(file);
    await Promise.all(Array.from({ length: 12 }, (_, i) => library.add(`note-${i}.txt`, bytes(`rent ${i}`))));
    const again = open(file);
    await again.load();
    expect(again.list().filter((d) => d.added)).toHaveLength(12);
  });

  it("replaces a file with the same name", async () => {
    const library = open();
    await library.add("a.txt", bytes("rent"));
    await library.add("a.txt", bytes("laptop"));
    expect(library.pages("a.txt")).toEqual([{ page: undefined, text: "laptop" }]);
    expect(library.chunkCount).toBe(2);
  });

  it("removes added files but not the samples", async () => {
    const library = open();
    await library.add("a.txt", bytes("rent"));
    expect(await library.remove("a.txt")).toBe(true);
    expect(await best(library, "rent")).toBe("sample.md");
    expect(await library.remove("sample.md")).toBe(false);
  });

  it.each([
    ["photo.png", "x", 415],
    ["../../secret.txt", "x", 400],
    ["sample.md", "x", 409],
    ["blank.txt", "   ", 422],
    ["broken.pdf", "not a pdf", 422],
  ])("refuses %s", async (name, text, status) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const library = open();
    await expect(library.add(name, bytes(text))).rejects.toMatchObject({ status });
    expect(library.list()).toHaveLength(1);
  });

  it("carries on after a file fails", async () => {
    const library = open();
    await library.add("photo.png", bytes("x")).catch(() => {});
    await library.add("a.txt", bytes("rent"));
    expect(library.pages("a.txt")).toBeDefined();
  });
});

import type { Server } from "node:http";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, type AppOptions } from "../src/app.js";
import { DocumentLibrary } from "../src/library.js";
import type { RagEvent } from "../src/rag.js";
import type { SourcePage } from "../src/loaders.js";
import { DenseRetriever } from "../src/retrieval.js";
import { VectorStore } from "../src/vectorStore.js";

let server: Server | undefined;
afterEach(() => {
  server?.close();
  vi.restoreAllMocks();
});

async function* goodAnswer(): AsyncGenerator<RagEvent> {
  yield { type: "sources", sources: [] };
  yield { type: "token", text: "24 days [1]." };
  yield { type: "done" };
}

const makeLibrary = (pages: SourcePage[] = []) => {
  const embedder = { model: "fake", embedDocuments: async (t: string[]) => t.map(() => [1]), embedQuery: async () => [1] };
  return new DocumentLibrary(new VectorStore(), pages, embedder, {
    file: path.join(mkdtempSync(path.join(tmpdir(), "docchat-")), "uploads.json"),
    chunkSize: 900,
    chunkOverlap: 150,
    createRetriever: (s) => new DenseRetriever(s, embedder),
  });
};

// starts the real app on a free port with a fake RAG pipeline
async function start(answer: (...args: unknown[]) => AsyncGenerator<RagEvent> = goodAnswer, options: Partial<AppOptions> = {}) {
  const spy = vi.fn(answer);
  const app = createApp({ answer: spy }, { info: () => ({ files: 2 }), perMinute: 0, perDay: 0, ...options });
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ask = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { url, ask, spy };
}

describe("server", () => {
  it("streams the answer", async () => {
    const { ask } = await start();
    const res = await ask({ question: "How many leave days?" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    expect(text).toContain("24 days [1].");
    expect(text).toContain('"type":"done"');
  });

  it("passes on which documents to search", async () => {
    const { ask, spy } = await start();
    await ask({ question: "hi", documents: ["a.txt"] });
    expect(spy).toHaveBeenCalledWith("hi", [], ["a.txt"]);
  });

  it("reports health", async () => {
    const { url } = await start();
    expect(await (await fetch(`${url}/api/health`)).json()).toEqual({ ok: true, files: 2 });
  });

  it("serves the documents, and nothing else on the disk", async () => {
    const { url } = await start(goodAnswer, {
      library: makeLibrary([
        { source: "team/handbook.md", text: "# Handbook\r\n\r\n\r\n24  days" },
        { source: "paper.pdf", page: 1, text: "one" },
        { source: "paper.pdf", page: 2, text: "two" },
      ]),
    });
    const get = (path: string) => fetch(`${url}/api/documents${path}`);
    expect((await (await get("")).json()).documents).toEqual([
      { source: "team/handbook.md", title: "Handbook", added: false },
      { source: "paper.pdf", title: "paper.pdf", added: false },
    ]);
    const handbook = await (await get("/team%2Fhandbook.md")).json();
    expect(handbook.pages[0].text).toBe("# Handbook\n\n24 days"); // same clean-up as the chunks
    expect((await (await get("/paper.pdf")).json()).pages).toHaveLength(2);
    expect((await get("/..%2F.env")).status).toBe(404);
  });

  it("adds and removes a document", async () => {
    const { url } = await start(goodAnswer, { library: makeLibrary(), allowUploads: true });
    const file = `${url}/api/documents/my%20notes.txt`;
    expect((await fetch(file, { method: "PUT", body: "Rent is due on the 5th." })).status).toBe(201);
    expect((await (await fetch(file)).json()).pages).toEqual([{ text: "Rent is due on the 5th." }]);
    expect((await fetch(file, { method: "DELETE" })).status).toBe(200);
    expect((await fetch(file)).status).toBe(404);
  });

  it("explains why a file was refused", async () => {
    const { url } = await start(goodAnswer, { library: makeLibrary(), allowUploads: true });
    const put = (name: string, body: string | Uint8Array<ArrayBuffer>) => fetch(`${url}/api/documents/${name}`, { method: "PUT", body });
    const photo = await put("photo.png", "x");
    expect(photo.status).toBe(415);
    expect((await photo.json()).error).toContain("PDF");
    expect((await put("empty.txt", "")).status).toBe(422);
    const big = await put("big.txt", new Uint8Array(21 * 1024 * 1024));
    expect(big.status).toBe(413);
    expect((await big.json()).error).toContain("20 MB");
  });

  it("refuses new documents when uploads are off", async () => {
    const { url } = await start(goodAnswer, { library: makeLibrary() });
    expect((await fetch(`${url}/api/documents/a.txt`, { method: "PUT", body: "x" })).status).toBe(404);
    expect((await (await fetch(`${url}/api/documents`)).json()).canAdd).toBe(false);
  });

  it.each([
    ["an empty question", { question: "   " }],
    ["a question that is too long", { question: "a".repeat(2001) }],
    ["history that isn't a list", { question: "hi", history: "x" }],
    ["documents that aren't names", { question: "hi", documents: [1] }],
    ["broken JSON", "{not json"],
  ])("rejects %s without calling the model", async (_name, body) => {
    const { ask, spy } = await start();
    const res = await ask(body);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBeTruthy();
    expect(spy).not.toHaveBeenCalled();
  });

  it("limits one visitor without blocking another", async () => {
    const { ask, spy } = await start(goodAnswer, { perMinute: 1, trustProxy: 1 });
    const first = { "X-Forwarded-For": "1.1.1.1" };
    expect((await ask({ question: "hi" }, first)).status).toBe(200);
    const blocked = await ask({ question: "hi" }, first);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await ask({ question: "hi" }, { "X-Forwarded-For": "2.2.2.2" })).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("stops everyone at the daily limit", async () => {
    const { ask } = await start(goodAnswer, { perDay: 1, trustProxy: 1 });
    await ask({ question: "hi" }, { "X-Forwarded-For": "1.1.1.1" });
    const res = await ask({ question: "hi" }, { "X-Forwarded-For": "2.2.2.2" });
    expect(res.status).toBe(429);
    expect((await res.json()).error).toContain("today");
  });

  it("doesn't count rejected questions", async () => {
    const { ask } = await start(goodAnswer, { perMinute: 1 });
    await ask({ question: "" });
    expect((await ask({ question: "hi" })).status).toBe(200);
  });

  it("hides error details from the visitor", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ask } = await start(async function* (): AsyncGenerator<RagEvent> {
      throw new Error("secret detail");
    });
    const text = await (await ask({ question: "hi" })).text();
    expect(text).toContain('"type":"error"');
    expect(text).not.toContain("secret detail");
  });

  it("explains when Gemini is out of quota", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ask } = await start(async function* (): AsyncGenerator<RagEvent> {
      throw Object.assign(new Error("quota"), { status: 429 });
    });
    expect(await (await ask({ question: "hi" })).text()).toContain("free quota");
  });
});

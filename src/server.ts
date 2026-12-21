import express, { type Request, type Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, requireApiKey } from "./config.js";
import { createGemini, GeminiChat, GeminiEmbedder } from "./gemini.js";
import { RagPipeline, type Turn } from "./rag.js";
import { createRetriever } from "./retrieval.js";
import { VectorStore } from "./vectorStore.js";

const MAX_QUESTION_CHARS = 2000;
const MAX_HISTORY = 8;

function parseBody(body: unknown): { question: string; history: Turn[] } | string {
  if (typeof body !== "object" || body === null) return "Request body must be JSON.";
  const { question, history = [] } = body as { question?: unknown; history?: unknown };
  if (typeof question !== "string" || !question.trim()) return "question must be a non-empty string.";
  if (question.length > MAX_QUESTION_CHARS) return `question must be at most ${MAX_QUESTION_CHARS} characters.`;
  if (!Array.isArray(history)) return "history must be an array.";
  const turns = history
    .filter(
      (t): t is Turn =>
        typeof t === "object" && t !== null &&
        (t.role === "user" || t.role === "assistant") &&
        typeof t.content === "string",
    )
    .slice(-MAX_HISTORY)
    .map((t) => ({ role: t.role, content: t.content.slice(0, MAX_QUESTION_CHARS) }));
  return { question: question.trim(), history: turns };
}

async function main() {
  const store = await VectorStore.load(config.indexPath);
  if (store.size === 0) {
    console.error(`The index at ${config.indexPath} is empty. Run "npm run ingest" first.`);
    process.exit(1);
  }
  if (store.embedModel !== config.embedModel) {
    console.error(`The index was built with ${store.embedModel}, but EMBED_MODEL is ${config.embedModel}. Run "npm run ingest" again.`);
    process.exit(1);
  }

  const ai = createGemini(requireApiKey());
  const embedder = new GeminiEmbedder(ai, config.embedModel, config.embedDim);
  const rag = new RagPipeline(
    createRetriever(config.retriever, store, embedder, { denseWeight: config.hybridDenseWeight }),
    new GeminiChat(ai, config.chatModel),
    { topK: config.topK, minScore: config.minScore },
  );

  const app = express();
  app.use(express.json({ limit: "64kb" }));
  app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public")));

  app.get("/api/health", (_req, res) => {
    const files = new Set(store.chunks.map((c) => c.source));
    res.json({ ok: true, files: files.size, chunks: store.size, retriever: config.retriever, chatModel: config.chatModel, embedModel: config.embedModel });
  });

  // SSE: sources, then tokens, then done
  app.post("/api/chat", async (req: Request, res: Response) => {
    const parsed = parseBody(req.body);
    if (typeof parsed === "string") {
      res.status(400).json({ error: parsed });
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);

    try {
      for await (const event of rag.answer(parsed.question, parsed.history)) send(event);
    } catch (err) {
      console.error(err);
      send({ type: "error", message: "The model request failed. Check the server logs." });
    }
    res.end();
  });

  app.listen(config.port, () => {
    console.log(`DocChat is running at http://localhost:${config.port} (${store.size} chunks indexed)`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

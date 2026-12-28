// The Express app without any startup code, so tests can run it with a fake model.
import express, { type NextFunction, type Request, type Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanText } from "./chunker.js";
import type { SourcePage } from "./loaders.js";
import type { RagPipeline, Turn } from "./rag.js";
import { RateLimiter } from "./rateLimit.js";

const MAX_QUESTION_CHARS = 2000;
const MAX_HISTORY = 8;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface AppOptions {
  info: Record<string, unknown>; // shown by /api/health
  documents?: SourcePage[]; // shown next to the chat
  perMinute: number; // questions per visitor per minute, 0 = no limit
  perDay: number; // questions per day for everyone together, 0 = no limit
  trustProxy?: number; // proxies in front of the app, needed to see the visitor's real IP
}

export function parseBody(body: unknown): { question: string; history: Turn[] } | string {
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

export function createApp(rag: Pick<RagPipeline, "answer">, options: AppOptions) {
  const perVisitor = new RateLimiter(options.perMinute, MINUTE);
  const everyone = new RateLimiter(options.perDay, DAY);

  const documents = new Map<string, { page?: number; text: string }[]>();
  for (const { source, page, text } of options.documents ?? []) {
    const pages = documents.get(source) ?? [];
    pages.push({ page, text: cleanText(text) });
    documents.set(source, pages);
  }

  const app = express();
  app.set("trust proxy", options.trustProxy ?? 0);
  app.use(express.json({ limit: "64kb" }));
  app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public")));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, ...options.info });
  });

  app.get("/api/documents", (_req, res) => {
    const list = [...documents].map(([source, pages]) => ({
      source,
      title: pages[0].text.match(/^# (.+)/)?.[1] ?? path.basename(source), // markdown title if there is one
    }));
    res.json({ documents: list });
  });

  // looked up by name in the map, so a request can't reach other files on the disk
  app.get("/api/documents/:source", (req, res) => {
    const pages = documents.get(req.params.source);
    if (!pages) {
      res.status(404).json({ error: "No such document." });
      return;
    }
    res.json({ source: req.params.source, pages });
  });

  // SSE: sources, then tokens, then done
  app.post("/api/chat", async (req: Request, res: Response) => {
    const parsed = parseBody(req.body);
    if (typeof parsed === "string") {
      res.status(400).json({ error: parsed });
      return;
    }

    // visitor first, so one person over their limit doesn't use up the shared one
    const wait = perVisitor.hit(req.ip ?? "unknown");
    if (wait > 0) {
      res.status(429).set("Retry-After", String(wait)).json({ error: `Too many questions. Please wait ${wait} seconds.` });
      return;
    }
    const dayWait = everyone.hit("all");
    if (dayWait > 0) {
      res.status(429).set("Retry-After", String(dayWait)).json({ error: "The demo has reached its limit for today. Please come back tomorrow." });
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    const send = (data: unknown) => res.write(`data: ${JSON.stringify(data)}\n\n`);

    try {
      for await (const event of rag.answer(parsed.question, parsed.history)) {
        if (res.destroyed) return; // visitor closed the page, stop paying for tokens
        send(event);
      }
    } catch (err) {
      console.error(err);
      const busy = (err as { status?: number }).status === 429;
      send({
        type: "error",
        message: busy
          ? "The AI model is busy or out of free quota. Please try again later."
          : "The model request failed. Please try again.",
      });
    }
    res.end();
  });

  // without this Express answers bad JSON with an HTML error page
  app.use((err: { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status === 413 ? "Request is too large." : status < 500 ? "Request body must be valid JSON." : "Something went wrong." });
  });

  return app;
}

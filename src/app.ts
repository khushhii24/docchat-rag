// The Express app without any startup code, so tests can run it with a fake model.
import express, { type NextFunction, type Request, type Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DocumentError, type DocumentLibrary } from "./library.js";
import type { RagPipeline, Turn } from "./rag.js";
import { RateLimiter } from "./rateLimit.js";

const MAX_QUESTION_CHARS = 2000;
const MAX_HISTORY = 8;
const MAX_FILE = "20mb";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface AppOptions {
  info: () => Record<string, unknown>; // shown by /api/health
  library?: DocumentLibrary; // shown next to the chat
  allowUploads?: boolean; // files can be added from the page
  perMinute: number; // questions per visitor per minute, 0 = no limit
  perDay: number; // questions per day for everyone together, 0 = no limit
  trustProxy?: number; // proxies in front of the app, needed to see the visitor's real IP
}

export function parseBody(body: unknown): { question: string; history: Turn[]; documents?: string[] } | string {
  if (typeof body !== "object" || body === null) return "Request body must be JSON.";
  const { question, history = [], documents } = body as Record<string, unknown>;
  if (typeof question !== "string" || !question.trim()) return "question must be a non-empty string.";
  if (question.length > MAX_QUESTION_CHARS) return `question must be at most ${MAX_QUESTION_CHARS} characters.`;
  if (!Array.isArray(history)) return "history must be an array.";
  if (documents !== undefined && !(Array.isArray(documents) && documents.every((d): d is string => typeof d === "string"))) {
    return "documents must be a list of names.";
  }
  const turns = history
    .filter(
      (t): t is Turn =>
        typeof t === "object" && t !== null &&
        (t.role === "user" || t.role === "assistant") &&
        typeof t.content === "string",
    )
    .slice(-MAX_HISTORY)
    .map((t) => ({ role: t.role, content: t.content.slice(0, MAX_QUESTION_CHARS) }));
  return { question: question.trim(), history: turns, documents };
}

export function createApp(rag: Pick<RagPipeline, "answer">, options: AppOptions) {
  const { library, allowUploads = false } = options;
  const perVisitor = new RateLimiter(options.perMinute, MINUTE);
  const everyone = new RateLimiter(options.perDay, DAY);

  const app = express();
  app.set("trust proxy", options.trustProxy ?? 0);
  app.use(express.json({ limit: "64kb" }));
  app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public")));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, ...options.info() });
  });

  app.get("/api/documents", (_req, res) => {
    res.json({ documents: library?.list() ?? [], canAdd: allowUploads });
  });

  // looked up by name in the library, so a request can't reach other files on the disk
  app.get("/api/documents/:source", (req, res) => {
    const pages = library?.pages(req.params.source);
    if (!pages) {
      res.status(404).json({ error: "No such document." });
      return;
    }
    res.json({ source: req.params.source, pages });
  });

  if (library && allowUploads) {
    // One file per request, sent as the raw body. Browsers don't let other websites send
    // PUT or DELETE here without permission, so only this page can change the library.
    app.put("/api/documents/:source", express.raw({ type: () => true, limit: MAX_FILE }), async (req, res) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new DocumentError(422, "This file is empty.");
      await library.add(req.params.source, req.body);
      res.status(201).json({ ok: true });
    });

    app.delete("/api/documents/:source", async (req, res) => {
      if (await library.remove(req.params.source)) res.json({ ok: true });
      else res.status(404).json({ error: "No such document." });
    });
  }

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
      for await (const event of rag.answer(parsed.question, parsed.history, parsed.documents)) {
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

  // without this Express answers errors with an HTML page
  app.use((err: { status?: number; type?: string }, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const fail = (status: number, error: string) => res.status(status).json({ error });
    if (err instanceof DocumentError) return fail(err.status, err.message);
    if (err.type === "entity.too.large") return fail(413, req.method === "PUT" ? "This file is larger than 20 MB." : "Request is too large.");
    if (err.type === "entity.parse.failed") return fail(400, "Request body must be valid JSON.");
    console.error(err);
    if (err.status === 429) return fail(503, "The AI model is out of free quota for now. Try again later.");
    fail(500, "Something went wrong. Please try again.");
  });

  return app;
}

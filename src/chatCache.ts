import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ChatModel } from "./gemini.js";

const SAVE_EVERY = 10;

/** Keeps model replies on disk, so repeating an eval or continuing after a quota stop costs nothing extra. */
export class CachedChat implements ChatModel {
  private replies = new Map<string, string>();
  private saving: Promise<void> = Promise.resolve();
  calls = 0;

  private constructor(
    private inner: ChatModel,
    private file: string,
    private tag: string,
  ) {}

  static async open(inner: ChatModel, file: string, tag: string): Promise<CachedChat> {
    const c = new CachedChat(inner, file, tag);
    try {
      c.replies = new Map(Object.entries(JSON.parse(await readFile(file, "utf8")) as Record<string, string>));
    } catch {
      // first run
    }
    return c;
  }

  async *stream(systemPrompt: string, userPrompt: string): AsyncIterable<string> {
    const key = createHash("sha256").update(JSON.stringify([this.tag, systemPrompt, userPrompt])).digest("hex");
    let reply = this.replies.get(key);
    if (reply === undefined) {
      reply = "";
      for await (const t of this.inner.stream(systemPrompt, userPrompt)) reply += t;
      this.replies.set(key, reply);
      if (++this.calls % SAVE_EVERY === 0) await this.save();
    }
    yield reply;
  }

  // one write at a time, several questions can finish together
  save(): Promise<void> {
    this.saving = this.saving.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeFile(this.file, JSON.stringify(Object.fromEntries(this.replies)));
    });
    return this.saving;
  }
}

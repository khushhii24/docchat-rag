import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Embedder } from "./gemini.js";

// disk cache so re-running eval with other chunk sizes doesn't re-embed everything
export class CachedEmbedder implements Embedder {
  private cache = new Map<string, number[]>();
  private dirty = false;
  hits = 0;
  misses = 0;

  private constructor(
    private inner: Embedder,
    private file: string,
    private tag: string,
  ) {}

  get model(): string {
    return this.inner.model;
  }

  // tag = anything else that changes the vectors (e.g. output dimension)
  static async open(inner: Embedder, file: string, tag = ""): Promise<CachedEmbedder> {
    const c = new CachedEmbedder(inner, file, tag);
    try {
      const data = JSON.parse(await readFile(file, "utf8")) as Record<string, number[]>;
      c.cache = new Map(Object.entries(data));
    } catch {
      // first run
    }
    return c;
  }

  private key(task: string, text: string): string {
    return `${this.inner.model}|${this.tag}|${task}|${createHash("sha256").update(text).digest("hex")}`;
  }

  private async embed(task: "doc" | "query", texts: string[]): Promise<number[][]> {
    const keys = texts.map((t) => this.key(task, t));
    const missing = [...new Set(keys.filter((k) => !this.cache.has(k)))];
    const missingTexts = missing.map((k) => texts[keys.indexOf(k)]);
    this.hits += texts.length - missing.length;
    this.misses += missing.length;
    if (missingTexts.length) {
      const vectors =
        task === "doc"
          ? await this.inner.embedDocuments(missingTexts)
          : await Promise.all(missingTexts.map((t) => this.inner.embedQuery(t)));
      missing.forEach((k, i) => this.cache.set(k, vectors[i]));
      this.dirty = true;
    }
    return keys.map((k) => this.cache.get(k)!);
  }

  embedDocuments(texts: string[]): Promise<number[][]> {
    return this.embed("doc", texts);
  }

  async embedQuery(text: string): Promise<number[]> {
    return (await this.embed("query", [text]))[0];
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    await mkdir(path.dirname(this.file), { recursive: true });
    await writeFile(this.file, JSON.stringify(Object.fromEntries(this.cache)));
    this.dirty = false;
  }
}

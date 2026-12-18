import { createHash } from "node:crypto";
import { chunkText } from "./chunker.js";
import type { SourcePage } from "./loaders.js";
import type { Chunk } from "./vectorStore.js";

export type PendingChunk = Omit<Chunk, "embedding">;

export function buildChunks(pages: SourcePage[], size: number, overlap: number): PendingChunk[] {
  const out: PendingChunk[] = [];
  for (const page of pages) {
    chunkText(page.text, size, overlap).forEach((text, i) => {
      const hash = createHash("sha256").update(`${page.source}|${page.page ?? ""}|${text}`).digest("hex");
      out.push({ id: `${page.source}#p${page.page ?? 1}-c${i + 1}`, source: page.source, page: page.page, text, hash });
    });
  }
  return out;
}

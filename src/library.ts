// The documents the app can search: the indexed docs/ folder plus files added from the page.
// Added files live in their own JSON file, so "npm run ingest" can't wipe them.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { cleanText } from "./chunker.js";
import { buildChunks } from "./corpus.js";
import type { Embedder } from "./gemini.js";
import { isSupported, parseDocument, type SourcePage } from "./loaders.js";
import type { Searchable } from "./rag.js";
import type { Retriever } from "./retrieval.js";
import { VectorStore, type Chunk, type SearchHit } from "./vectorStore.js";

const MAX_CHUNKS = 2000; // per file, roughly 500 pages

/** A problem with the file itself. The message is written for the person adding it. */
export class DocumentError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface StoredDocument {
  source: string;
  pages: SourcePage[];
  chunks: Chunk[];
}

export interface LibraryOptions {
  file: string; // where added documents are saved
  chunkSize: number;
  chunkOverlap: number;
  createRetriever: (store: VectorStore) => Retriever;
}

export class DocumentLibrary implements Searchable {
  private samplePages = new Map<string, SourcePage[]>();
  private added = new Map<string, StoredDocument>();
  private retriever: Retriever;
  private store: VectorStore; // samples and added documents together
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private samples: VectorStore,
    pages: SourcePage[],
    private embedder: Embedder,
    private options: LibraryOptions,
  ) {
    for (const page of pages) {
      this.samplePages.set(page.source, [...(this.samplePages.get(page.source) ?? []), tidy(page)]);
    }
    this.store = samples;
    this.retriever = options.createRetriever(samples);
  }

  /** Reads the documents added earlier. */
  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.options.file, "utf8");
    } catch {
      return; // nothing added yet
    }
    const data = JSON.parse(raw) as { embedModel: string; documents: StoredDocument[] };
    for (const doc of data.documents) {
      // vectors from another model can't be compared with new ones
      const chunks = data.embedModel === this.embedder.model ? doc.chunks : await this.embed(doc.pages);
      this.added.set(doc.source, { ...doc, chunks });
    }
    this.refresh();
  }

  get chunkCount(): number {
    return this.samples.size + [...this.added.values()].reduce((n, d) => n + d.chunks.length, 0);
  }

  list() {
    const entry = (source: string, pages: SourcePage[], added: boolean) => ({
      source,
      title: pages[0].text.match(/^# (.+)/)?.[1] ?? path.basename(source), // markdown title if there is one
      added,
    });
    return [
      ...[...this.added.values()].map((d) => entry(d.source, d.pages, true)),
      ...[...this.samplePages].map(([source, pages]) => entry(source, pages, false)),
    ];
  }

  pages(source: string) {
    const pages = this.added.get(source)?.pages ?? this.samplePages.get(source);
    return pages?.map(({ page, text }) => ({ page, text }));
  }

  retrieve(query: string, k: number, only?: string[]): Promise<SearchHit[]> {
    if (!only) return this.retriever.retrieve(query, k);
    const wanted = new Set(only);
    const chunks = this.store.chunks.filter((c) => wanted.has(c.source));
    if (chunks.length === this.store.size) return this.retriever.retrieve(query, k);
    return this.options.createRetriever(new VectorStore(chunks, this.store.embedModel)).retrieve(query, k);
  }

  /** Reads, splits and embeds a file, then makes it searchable. The same name replaces the old version. */
  add(name: string, bytes: Uint8Array): Promise<void> {
    return this.inTurn(async () => {
      if (!name || name !== path.basename(name) || /[\\/\p{Cc}]/u.test(name) || name.length > 200) {
        throw new DocumentError(400, "This file name can't be used. Rename the file and add it again.");
      }
      if (!isSupported(name)) throw new DocumentError(415, "Only PDF, .md and .txt files can be added.");
      if (this.samplePages.has(name)) throw new DocumentError(409, "A built-in document already has this name. Rename the file and add it again.");

      let pages: SourcePage[];
      try {
        pages = (await parseDocument(name, bytes)).map(tidy);
      } catch (err) {
        console.error(err);
        throw new DocumentError(422, "This file couldn't be read. It may be damaged or locked with a password.");
      }
      if (pages.length === 0) throw new DocumentError(422, "No text was found. If this is a scan, run it through OCR first.");

      this.added.set(name, { source: name, pages, chunks: await this.embed(pages) });
      this.refresh();
      await this.save();
    });
  }

  /** Returns false if there's no added document with this name. Documents from docs/ can't be removed here. */
  remove(name: string): Promise<boolean> {
    return this.inTurn(async () => {
      if (!this.added.delete(name)) return false;
      this.refresh();
      await this.save();
      return true;
    });
  }

  private async embed(pages: SourcePage[]): Promise<Chunk[]> {
    const pending = buildChunks(pages, this.options.chunkSize, this.options.chunkOverlap);
    if (pending.length > MAX_CHUNKS) throw new DocumentError(413, "This document is too long. Split it into smaller files and add those.");
    const vectors = await this.embedder.embedDocuments(pending.map((c) => c.text));
    return pending.map((c, i) => ({ ...c, embedding: vectors[i] }));
  }

  private refresh() {
    const chunks = [...this.samples.chunks, ...[...this.added.values()].flatMap((d) => d.chunks)];
    this.store = new VectorStore(chunks, this.embedder.model);
    this.retriever = this.options.createRetriever(this.store);
  }

  // write a copy first, so a crash halfway can't leave a broken file
  private async save() {
    await mkdir(path.dirname(this.options.file), { recursive: true });
    const temp = `${this.options.file}.tmp`;
    await writeFile(temp, JSON.stringify({ embedModel: this.embedder.model, documents: [...this.added.values()] }));
    await rename(temp, this.options.file);
  }

  // one change at a time, so two saves can't overwrite each other
  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => {});
    return result;
  }
}

// same clean-up as the chunker, so the page can find a chunk inside the text
const tidy = (page: SourcePage): SourcePage => ({ ...page, text: cleanText(page.text) });

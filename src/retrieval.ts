// dense / bm25 / hybrid retrievers behind one interface so eval can swap them.
// hybrid = reciprocal rank fusion (Cormack et al. 2009). Fusing ranks instead of
// raw scores avoids normalising cosine vs BM25.
import { Bm25Index } from "./bm25.js";
import type { Embedder } from "./gemini.js";
import { dot, normalize, type SearchHit, type VectorStore } from "./vectorStore.js";

export type RetrieverName = "dense" | "bm25" | "hybrid";
export const RETRIEVERS: RetrieverName[] = ["dense", "bm25", "hybrid"];

export interface Retriever {
  readonly name: RetrieverName;
  retrieve(query: string, k: number): Promise<SearchHit[]>;
}

function rankOrder(scores: number[]): number[] {
  return scores.map((_, i) => i).sort((a, b) => scores[b] - scores[a] || a - b);
}

export class DenseRetriever implements Retriever {
  readonly name = "dense";
  constructor(
    private store: VectorStore,
    private embedder: Embedder,
  ) {}

  async retrieve(query: string, k: number): Promise<SearchHit[]> {
    const q = normalize(await this.embedder.embedQuery(query));
    const scores = this.store.chunks.map((c) => dot(q, c.embedding));
    return rankOrder(scores)
      .slice(0, k)
      .map((i) => ({ chunk: this.store.chunks[i], score: scores[i], scores: { dense: scores[i] } }));
  }
}

export class Bm25Retriever implements Retriever {
  readonly name = "bm25";
  private index: Bm25Index;
  constructor(private store: VectorStore) {
    this.index = new Bm25Index(store.chunks.map((c) => c.text));
  }

  async retrieve(query: string, k: number): Promise<SearchHit[]> {
    const scores = this.index.scores(query);
    return rankOrder(scores)
      .filter((i) => scores[i] > 0)
      .slice(0, k)
      .map((i) => ({ chunk: this.store.chunks[i], score: scores[i], scores: { bm25: scores[i] } }));
  }
}

export interface HybridOptions {
  rrfK?: number; // 60, as in the paper
  candidates?: number;
  // share of the fused score given to the dense list; 0.5 = plain RRF
  denseWeight?: number;
}

export class HybridRetriever implements Retriever {
  readonly name = "hybrid";
  private index: Bm25Index;
  private rrfK: number;
  private candidates: number;
  private denseWeight: number;

  constructor(
    private store: VectorStore,
    private embedder: Embedder,
    options: HybridOptions = {},
  ) {
    this.index = new Bm25Index(store.chunks.map((c) => c.text));
    this.rrfK = options.rrfK ?? 60;
    this.candidates = options.candidates ?? 20;
    this.denseWeight = options.denseWeight ?? 0.5;
    if (this.denseWeight < 0 || this.denseWeight > 1) throw new Error("denseWeight must be between 0 and 1");
  }

  async retrieve(query: string, k: number): Promise<SearchHit[]> {
    const q = normalize(await this.embedder.embedQuery(query));
    const dense = this.store.chunks.map((c) => dot(q, c.embedding));
    const bm25 = this.index.scores(query);

    const fused = new Map<number, number>();
    // weights are doubled so that 0.5 gives exactly the unweighted RRF scores
    const add = (order: number[], weight: number) =>
      order.slice(0, this.candidates).forEach((doc, rank) => {
        fused.set(doc, (fused.get(doc) ?? 0) + (2 * weight) / (this.rrfK + rank + 1));
      });
    add(rankOrder(dense), this.denseWeight);
    add(rankOrder(bm25).filter((i) => bm25[i] > 0), 1 - this.denseWeight); // skip zero-score chunks

    return [...fused.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, k)
      .map(([i, score]) => ({
        chunk: this.store.chunks[i],
        score,
        scores: { dense: dense[i], bm25: bm25[i] },
      }));
  }
}

export function createRetriever(
  name: RetrieverName,
  store: VectorStore,
  embedder: Embedder,
  hybrid: HybridOptions = {},
): Retriever {
  switch (name) {
    case "dense":
      return new DenseRetriever(store, embedder);
    case "bm25":
      return new Bm25Retriever(store);
    case "hybrid":
      return new HybridRetriever(store, embedder, hybrid);
  }
}

export function parseRetrieverName(raw: string): RetrieverName {
  if ((RETRIEVERS as string[]).includes(raw)) return raw as RetrieverName;
  throw new Error(`Unknown retriever "${raw}". Use one of: ${RETRIEVERS.join(", ")}`);
}

// Only the dense score is on a fixed scale, so that's what gets thresholded.
// With bm25 alone there's nothing to compare against, any match passes.
export function passesRelevanceGate(hits: SearchHit[], minScore: number): boolean {
  if (hits.length === 0) return false;
  const dense = hits.map((h) => h.scores?.dense).filter((s): s is number => s !== undefined);
  return dense.length === 0 ? true : Math.max(...dense) >= minScore;
}

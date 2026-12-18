import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface Chunk {
  id: string;
  source: string;
  page?: number;
  text: string;
  hash: string; // sha256(source|page|text)
  embedding: number[];
}

export interface SearchHit {
  chunk: Chunk;
  score: number; // cosine, bm25 or rrf depending on the retriever
  scores?: { dense?: number; bm25?: number };
}

interface IndexFile {
  version: 1;
  embedModel: string;
  dimensions: number;
  createdAt: string;
  chunks: Chunk[];
}

export function normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((sum, x) => sum + x * x, 0));
  return norm === 0 ? v.slice() : v.map((x) => x / norm);
}

// == cosine similarity for unit vectors
export function dot(a: number[], b: number[]): number {
  if (a.length !== b.length) throw new Error(`Dimension mismatch: ${a.length} vs ${b.length}`);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

// Brute force over a JSON file. Fine for a few thousand chunks.
export class VectorStore {
  constructor(
    public chunks: Chunk[] = [],
    public embedModel = "",
  ) {}

  get size(): number {
    return this.chunks.length;
  }

  get dimensions(): number {
    return this.chunks[0]?.embedding.length ?? 0;
  }

  search(query: number[], k: number, minScore = -1): SearchHit[] {
    const q = normalize(query);
    return this.chunks
      .map((chunk) => ({ chunk, score: dot(q, chunk.embedding) }))
      .filter((hit) => hit.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }

  async save(file: string): Promise<void> {
    const data: IndexFile = {
      version: 1,
      embedModel: this.embedModel,
      dimensions: this.dimensions,
      createdAt: new Date().toISOString(),
      chunks: this.chunks,
    };
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data));
  }

  static async load(file: string): Promise<VectorStore> {
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch {
      return new VectorStore();
    }
    const data = JSON.parse(raw) as IndexFile;
    if (data.version !== 1) throw new Error(`Unsupported index version in ${file}`);
    return new VectorStore(data.chunks, data.embedModel);
  }
}

import "dotenv/config";
import { parseRetrieverName } from "./retrieval.js";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
}

export const config = {
  apiKey: process.env.GEMINI_API_KEY ?? "",
  chatModel: process.env.CHAT_MODEL ?? "gemini-3.5-flash-lite",
  embedModel: process.env.EMBED_MODEL ?? "gemini-embedding-001",
  embedDim: num("EMBED_DIM", 768),
  docsDir: process.env.DOCS_DIR ?? "docs",
  indexPath: process.env.INDEX_PATH ?? "storage/index.json",
  uploadsPath: process.env.UPLOADS_PATH ?? "storage/uploads.json",
  allowUploads: process.env.ALLOW_UPLOADS !== "false",
  chunkSize: num("CHUNK_SIZE", 900),
  chunkOverlap: num("CHUNK_OVERLAP", 150),
  retriever: parseRetrieverName(process.env.RETRIEVER ?? "dense"),
  topK: num("TOP_K", 4),
  rerank: process.env.RERANK === "true",
  rerankCandidates: num("RERANK_CANDIDATES", 20),
  minScore: num("MIN_SCORE", 0.45),
  hybridDenseWeight: num("HYBRID_DENSE_WEIGHT", 0.5),
  port: num("PORT", 3000),
  rateLimitPerMinute: num("RATE_LIMIT_PER_MINUTE", 10),
  rateLimitPerDay: num("RATE_LIMIT_PER_DAY", 200),
  trustProxy: num("TRUST_PROXY", 0),
  demoNote: process.env.DEMO_NOTE ?? "",
};

export function requireApiKey(): string {
  if (!config.apiKey) {
    console.error(
      "Missing GEMINI_API_KEY. Copy .env.example to .env and paste your key from https://aistudio.google.com/apikey",
    );
    process.exit(1);
  }
  return config.apiKey;
}

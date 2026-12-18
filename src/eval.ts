/**
 * Retrieval evaluation. For each test question, finds the rank of the first
 * retrieved chunk that comes from the expected file AND contains the expected
 * passage (so "right file, wrong section" counts as a miss).
 *
 *   hit@1  = share of questions where the best result is the right passage
 *   hit@k  = share of questions where the right passage is anywhere in the top k
 *   MRR    = mean of 1 / rank of the right passage (0 if it was not retrieved)
 *
 * Only the embedding API is called, so this is cheap to run after every change
 * to chunk size, overlap or the embedding model.
 */
import { readFile } from "node:fs/promises";
import { config, requireApiKey } from "./config.js";
import { createGemini, GeminiEmbedder } from "./gemini.js";
import { VectorStore } from "./vectorStore.js";

export interface EvalCase {
  question: string;
  expectedSource: string;
  mustContain: string;
}

async function main() {
  const file = process.argv[2] ?? "eval/questions.json";
  const cases = JSON.parse(await readFile(file, "utf8")) as EvalCase[];
  const store = await VectorStore.load(config.indexPath);
  if (store.size === 0) throw new Error(`Index is empty. Run "npm run ingest" first.`);

  const embedder = new GeminiEmbedder(createGemini(requireApiKey()), config.embedModel, config.embedDim);
  const k = config.topK;
  let top1 = 0;
  let topK = 0;
  let reciprocalRanks = 0;

  for (const c of cases) {
    const results = store.search(await embedder.embedQuery(c.question), k);
    const rank =
      results.findIndex((r) => r.chunk.source === c.expectedSource && r.chunk.text.includes(c.mustContain)) + 1;
    if (rank === 1) top1++;
    if (rank > 0) {
      topK++;
      reciprocalRanks += 1 / rank;
    }
    const score = results[0]?.score.toFixed(3) ?? "-";
    console.log(`${rank > 0 ? "PASS" : "MISS"}  rank ${rank || "-"}  top score ${score}  ${c.question}`);
  }

  const pct = (n: number) => `${((n / cases.length) * 100).toFixed(1)}%`;
  console.log(
    `\n${cases.length} questions, ${store.size} chunks | hit@1: ${pct(top1)} | hit@${k}: ${pct(topK)} | MRR: ${(reciprocalRanks / cases.length).toFixed(3)}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

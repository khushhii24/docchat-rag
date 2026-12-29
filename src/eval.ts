// npm run eval [-- --docs corpus/papers --questions eval/papers-questions.json] [--split dev|test] [--retrievers bm25] [--dense-weights 0.5,0.7] [--chunks 400:80,900:150] [--rerank 20] [--gate eval/baseline.json] [--save-baseline]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { CachedChat } from "./chatCache.js";
import { config } from "./config.js";
import { buildChunks } from "./corpus.js";
import { CachedEmbedder } from "./embedCache.js";
import { evaluateRun, findRegressions, questionSplit, renderReport, type EvalCase, type RunResult, type RunSetup } from "./evaluate.js";
import { createGemini, GeminiChat, GeminiEmbedder, type Embedder } from "./gemini.js";
import { loadDocuments } from "./loaders.js";
import { Reranker } from "./rerank.js";
import { createRetriever, parseRetrieverName } from "./retrieval.js";
import { VectorStore } from "./vectorStore.js";

const { values: args } = parseArgs({
  options: {
    questions: { type: "string", default: "eval/questions.json" },
    docs: { type: "string" },
    split: { type: "string" },
    "dense-weights": { type: "string" },
    retrievers: { type: "string" },
    chunks: { type: "string" },
    k: { type: "string" },
    rerank: { type: "string" }, // candidates for the reranker; runs every retriever with and without it
    out: { type: "string", default: "eval/results" },
    gate: { type: "string" },
    "save-baseline": { type: "boolean", default: false },
    baseline: { type: "string", default: "eval/baseline.json" },
  },
});

function parseChunkSettings(raw: string | undefined): [number, number][] {
  if (!raw) return [[config.chunkSize, config.chunkOverlap]];
  return raw.split(",").map((pair) => {
    const [size, overlap] = pair.split(":").map(Number);
    if (!Number.isFinite(size) || !Number.isFinite(overlap)) throw new Error(`Bad --chunks entry "${pair}", expected size:overlap`);
    return [size, overlap];
  });
}

function validateCases(cases: EvalCase[]): void {
  const ids = new Set<string>();
  for (const c of cases) {
    if (!c.id || !c.question) throw new Error(`Every question needs an id and a question: ${JSON.stringify(c)}`);
    if (ids.has(c.id)) throw new Error(`Duplicate question id "${c.id}"`);
    if (Boolean(c.expectedSource) !== Boolean(c.mustContain)) {
      throw new Error(`Question "${c.id}" must have both expectedSource and mustContain, or neither (unanswerable)`);
    }
    ids.add(c.id);
  }
}

async function main() {
  const all = JSON.parse(await readFile(args.questions!, "utf8")) as EvalCase[];
  validateCases(all);
  if (args.split && args.split !== "dev" && args.split !== "test") throw new Error("--split must be dev or test");
  const cases = args.split ? all.filter((c) => questionSplit(c.id) === args.split) : all;
  if (args.split) console.log(`Using the ${args.split} split: ${cases.length} of ${all.length} questions`);

  const denseWeights = (args["dense-weights"] ?? String(config.hybridDenseWeight)).split(",").map(Number);
  if (denseWeights.some((w) => !(w >= 0 && w <= 1))) throw new Error("--dense-weights must be numbers between 0 and 1");

  const retrievers = (args.retrievers ?? (config.apiKey ? "dense,bm25,hybrid" : "bm25")).split(",").map(parseRetrieverName);
  const needsEmbeddings = retrievers.some((r) => r !== "bm25");
  if (needsEmbeddings && !config.apiKey) {
    throw new Error('Dense and hybrid retrieval need GEMINI_API_KEY in .env. Run "npm run eval -- --retrievers bm25" to evaluate keyword search alone.');
  }
  const k = args.k ? Number(args.k) : config.topK;

  let embedder: CachedEmbedder | undefined;
  if (needsEmbeddings) {
    const gemini: Embedder = new GeminiEmbedder(createGemini(config.apiKey), config.embedModel, config.embedDim);
    embedder = await CachedEmbedder.open(gemini, "storage/embed-cache.json", `dim${config.embedDim}`);
  }

  const candidates = args.rerank ? Number(args.rerank) : 0;
  if (args.rerank && !(candidates > 0)) throw new Error("--rerank must be a number of candidates, e.g. 20");
  if (candidates && !config.apiKey) throw new Error("--rerank needs GEMINI_API_KEY in .env");
  const chat = candidates
    ? await CachedChat.open(new GeminiChat(createGemini(config.apiKey), config.chatModel, 6, 0), "storage/rerank-cache.json", config.chatModel)
    : undefined;
  // no real time limit here: a skipped rerank would quietly count as a result
  const reranker = chat && new Reranker(chat, candidates, 10 * 60_000);

  const docsDir = args.docs ?? config.docsDir;
  const pages = await loadDocuments(docsDir);
  if (pages.length === 0) throw new Error(`No documents found in ./${docsDir}`);

  const runs: RunResult[] = [];
  for (const [size, overlap] of parseChunkSettings(args.chunks)) {
    const pending = buildChunks(pages, size, overlap);
    const vectors = embedder ? await embedder.embedDocuments(pending.map((c) => c.text)) : [];
    await embedder?.save(); // keep progress if a later step hits the quota
    const store = new VectorStore(
      pending.map((c, i) => ({ ...c, embedding: vectors[i] ?? [] })),
      config.embedModel,
    );
    const variants = retrievers.flatMap((name) =>
      name === "hybrid" && (denseWeights.length > 1 || denseWeights[0] !== 0.5)
        ? denseWeights.map((w) => ({ name, label: `hybrid-w${w}`, denseWeight: w }))
        : [{ name, label: undefined as string | undefined, denseWeight: denseWeights[0] }],
    );
    const setups = variants.flatMap((v) => [
      { ...v, reranker: undefined },
      ...(reranker ? [{ ...v, label: `${v.label ?? v.name}+rerank${candidates}`, reranker }] : []),
    ]);
    for (const { name, label, denseWeight, reranker } of setups) {
      const setup: RunSetup = { chunkSize: size, chunkOverlap: overlap, retriever: name, label };
      const retriever = createRetriever(name, store, embedder!, { denseWeight });
      const run = await evaluateRun(setup, store.chunks, retriever, cases, k, config.minScore, reranker);
      runs.push(run);
      const m = run.metrics;
      console.log(
        `${run.key.padEnd(18)} ${String(run.chunks).padStart(4)} chunks | recall@${k} ${m.recallK.mean.toFixed(3)} ` +
          `| MRR ${m.mrr.mean.toFixed(3)} | nDCG@${k} ${m.ndcgK.mean.toFixed(3)}`,
      );
    }
  }
  await embedder?.save();
  await chat?.save();
  if (chat) console.log(`Rerank cache: ${chat.calls} new model calls`);
  if (embedder) console.log(`Embedding cache: ${embedder.hits} reused, ${embedder.misses} new`);

  const report = renderReport(runs, { questionsFile: args.questions!, embedModel: needsEmbeddings ? config.embedModel : "none (BM25 only)", minScore: config.minScore });
  await mkdir(args.out!, { recursive: true });
  await writeFile(path.join(args.out!, "latest.md"), report);
  await writeFile(path.join(args.out!, "latest.json"), JSON.stringify(runs, null, 2));
  console.log(`\nReport written to ${path.join(args.out!, "latest.md")}`);

  if (args["save-baseline"]) {
    await writeFile(args.baseline!, JSON.stringify(runs, null, 2));
    console.log(`Baseline saved to ${args.baseline}`);
  }

  if (args.gate) {
    const baseline = JSON.parse(await readFile(args.gate, "utf8")) as RunResult[];
    const failures = findRegressions(baseline, runs);
    if (failures.length) {
      console.error(`\nQuality gate FAILED, statistically significant drops against ${args.gate}:`);
      for (const f of failures) console.error(`  - ${f}`);
      process.exit(1);
    }
    console.log(`Quality gate passed against ${args.gate}.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
